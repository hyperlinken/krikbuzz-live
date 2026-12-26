import { setTimeout as sleep, setImmediate as yieldToEventLoop } from 'node:timers/promises';
import type { ResetEvent, SyncEvent } from '@krikbuzz/contracts';
import { WS_CLOSE } from '@krikbuzz/contracts';
import type { Logger } from '../log.ts';

/** One serialised ball. The buffer is encoded once and shared by every socket. */
export interface BallFrame {
  seq: number;
  overClosed: boolean;
  data: Buffer;
}

export interface RoomEvent {
  id: number;
  json: string;
}

/** What a room reads from durable storage. Tests swap this to force exact interleavings. */
export interface RoomSource {
  head(): Promise<{ seq: number; eventId: number }>;
  /** Committed balls from `from` to `to` inclusive, ascending. */
  balls(from: number, to: number): Promise<BallFrame[]>;
  /** Room events after `afterId`, ascending. */
  events(afterId: number): Promise<RoomEvent[]>;
  /** The current leaderboard, serialised for broadcast. */
  leaderboard(): Promise<string>;
}

/** The part of a `ws` socket a subscriber needs. */
export interface Peer {
  readonly bufferedAmount: number;
  send(data: Buffer | string, options: { binary: boolean }): void;
  close(code: number, reason: string): void;
}

export interface RoomOptions {
  matchId: string;
  source: RoomSource;
  log: Logger;
  pollMs?: number;
  ringSize?: number;
  highWaterBytes?: number;
  drainTimeoutMs?: number;
}

const CHUNK = 256;
const MAX_CACHED_CHUNKS = 64;
const TEXT = { binary: false } as const;

/**
 * One connected fan. `#pump` is the only code that writes balls to this socket and only one
 * runs at a time, so a live ball that arrives during replay simply waits behind the older ones.
 */
export class Subscriber {
  #room: Room;
  #peer: Peer;
  #next = 0;
  #target = 0;
  #started = false;
  #running = false;
  #live = false;
  #closed = false;

  constructor(room: Room, peer: Peer) {
    this.#room = room;
    this.#peer = peer;
  }

  /** Raises the last seq this fan is owed. Repeats and late hints are harmless. */
  raise(target: number): void {
    if (target > this.#target) this.#target = target;
    this.#wake();
  }

  /** Begins sending at `next`. Anything raised before this point has already been counted. */
  start(next: number): void {
    this.#next = next;
    this.#started = true;
    this.#wake();
  }

  /** Chat, commentary and ranks go only to fans who are caught up. Others refetch on `sync`. */
  deliver(data: Buffer): void {
    if (this.#closed || !this.#live) return;
    if (this.#peer.bufferedAmount > this.#room.highWaterBytes) {
      this.#live = false;
      return;
    }
    this.#peer.send(data, TEXT);
  }

  reset(headSeq: number): void {
    const event: ResetEvent = { type: 'reset', matchId: this.#room.matchId, headSeq };
    this.#peer.send(JSON.stringify(event), TEXT);
    this.#close(WS_CLOSE.futureCursor, 'cursor is ahead of the match');
  }

  /** Called when the socket has gone. Stops the pump at its next step. */
  detach(): void {
    this.#closed = true;
  }

  #close(code: number, reason: string): void {
    this.#closed = true;
    this.#room.leave(this);
    this.#peer.close(code, reason);
  }

  #wake(): void {
    if (!this.#started || this.#running || this.#closed) return;
    this.#running = true;
    void this.#pump();
  }

  async #pump(): Promise<void> {
    try {
      while (!this.#closed) {
        if (this.#next > this.#target) {
          // Nothing is awaited between this check and clearing `#running`. A ball that lands
          // afterwards always finds the flag down and starts a new pump.
          if (!this.#live) {
            this.#live = true;
            const event: SyncEvent = {
              type: 'sync',
              matchId: this.#room.matchId,
              throughSeq: this.#next - 1,
            };
            this.#peer.send(JSON.stringify(event), TEXT);
          }
          this.#running = false;
          return;
        }
        const recent = this.#room.recent(this.#next, this.#target);
        const frames = recent ?? (await this.#room.history(this.#next));
        if (this.#closed) return;
        for (const frame of frames) {
          if (frame.seq !== this.#next) throw new Error(`Expected ${this.#next}, got ${frame.seq}`);
          this.#peer.send(frame.data, TEXT);
          this.#next += 1;
        }
        if (this.#peer.bufferedAmount > this.#room.highWaterBytes) await this.#drain();
        // A long replay served from cache must not hold up everyone else's live balls.
        if (!recent) await yieldToEventLoop();
      }
    } catch (error) {
      this.#room.log.warn({ err: error, matchId: this.#room.matchId }, 'closing a stalled socket');
      this.#close(WS_CLOSE.retry, 'reconnect with your last seq');
    } finally {
      this.#running = false;
    }
  }

  /** Waits for a slow connection to empty its queue instead of piling more history onto it. */
  async #drain(): Promise<void> {
    const deadline = Date.now() + this.#room.drainTimeoutMs;
    while (!this.#closed && this.#peer.bufferedAmount > this.#room.highWaterBytes / 2) {
      if (Date.now() > deadline) throw new Error('The socket did not drain in time');
      await sleep(25);
    }
  }
}

/**
 * Everyone watching one match on this replica. New balls are read once per room, kept in a small
 * ring and handed to each subscriber. Hints from the writer or Redis only make this faster: the
 * poll finds every committed ball and event on its own, including the last one.
 */
export class Room {
  readonly matchId: string;
  readonly log: Logger;
  readonly highWaterBytes: number;
  readonly drainTimeoutMs: number;
  #source: RoomSource;
  #pollMs: number;
  #ringSize: number;
  #ring: BallFrame[] = [];
  #head = 0;
  #wanted = 0;
  #eventCursor = 0;
  #eventsWanted = 0;
  #subscribers = new Set<Subscriber>();
  #chunks = new Map<number, Promise<BallFrame[]>>();
  #opening: Promise<void> | null = null;
  #filling: Promise<void> | null = null;
  #pulling: Promise<void> | null = null;
  #ranking: Promise<void> | null = null;
  #ranksDirty = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(options: RoomOptions) {
    this.matchId = options.matchId;
    this.log = options.log;
    this.highWaterBytes = options.highWaterBytes ?? 512 * 1024;
    this.drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
    this.#source = options.source;
    this.#pollMs = options.pollMs ?? 250;
    this.#ringSize = options.ringSize ?? CHUNK;
  }

  get size(): number {
    return this.#subscribers.size;
  }

  get head(): number {
    return this.#head;
  }

  /**
   * Adds a fan who last applied `since`, or who wants live balls only when it is null.
   * The socket joins the room before anything is read, so a ball committed at any point from
   * here on either raises its target or is already covered by the head it starts from.
   */
  async join(peer: Peer, since: number | null): Promise<Subscriber> {
    const subscriber = new Subscriber(this, peer);
    this.#subscribers.add(subscriber);
    try {
      await this.#open();
      // Another replica may have shown this fan a ball that has not reached us yet.
      if (since !== null && since > this.#head) await this.refresh();
    } catch (error) {
      this.leave(subscriber);
      throw error;
    }
    if (since !== null && since > this.#head) {
      subscriber.reset(this.#head);
      return subscriber;
    }
    subscriber.raise(this.#head);
    subscriber.start((since ?? this.#head) + 1);
    return subscriber;
  }

  leave(subscriber: Subscriber): void {
    subscriber.detach();
    this.#subscribers.delete(subscriber);
  }

  /** A ball this process just committed. Skips the database read when it is the next in line. */
  offer(frame: BallFrame): void {
    if (this.#timer && frame.seq === this.#head + 1) this.#append(frame);
    else this.hint(frame.seq);
  }

  /** Someone says `seq` has been committed. The rows are always read from storage. */
  hint(seq: number): void {
    if (seq > this.#wanted) this.#wanted = seq;
    if (this.#timer && this.#wanted > this.#head) this.#filling ??= this.#fill();
  }

  /** Reads the durable head and anything new behind it. */
  async refresh(): Promise<void> {
    const head = await this.#source.head();
    this.hint(head.seq);
    this.#pullEvents(head.eventId);
    await this.#filling;
  }

  /** Something other than a ball changed, so look for new room events now. */
  poke(): void {
    if (this.#timer) this.refresh().catch(this.#logFailure);
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    for (const subscriber of this.#subscribers) subscriber.detach();
    this.#subscribers.clear();
  }

  /** Frames from the in-memory ring, or undefined when `from` is older than the ring. */
  recent(from: number, to: number): BallFrame[] | undefined {
    const first = this.#ring[0]?.seq;
    if (first === undefined || from < first) return undefined;
    return this.#ring.slice(from - first, to - first + 1);
  }

  /**
   * Older frames, from `from` to the end of its chunk. Chunks are complete and never change, so
   * a thousand fans reconnecting together cost one query per chunk.
   */
  async history(from: number): Promise<BallFrame[]> {
    const index = Math.floor((from - 1) / CHUNK);
    const start = index * CHUNK + 1;
    const end = Math.min(start + CHUNK - 1, (this.#ring[0]?.seq ?? this.#head + 1) - 1);
    const complete = end === start + CHUNK - 1;
    let chunk = this.#chunks.get(index);
    if (!chunk) {
      chunk = this.#source.balls(start, end);
      if (complete) {
        this.#chunks.set(index, chunk);
        chunk.catch(() => this.#chunks.delete(index));
        const oldest = this.#chunks.keys().next().value;
        if (this.#chunks.size > MAX_CACHED_CHUNKS && oldest !== undefined) {
          this.#chunks.delete(oldest);
        }
      }
    }
    const frames = (await chunk).slice(from - start);
    if (frames.length === 0) throw new Error(`Ball ${from} is missing from storage`);
    return frames;
  }

  #open(): Promise<void> {
    this.#opening ??= this.#load().catch((error: unknown) => {
      this.#opening = null;
      throw error;
    });
    return this.#opening;
  }

  async #load(): Promise<void> {
    const head = await this.#source.head();
    this.#ring = await this.#source.balls(Math.max(1, head.seq - this.#ringSize + 1), head.seq);
    this.#head = head.seq;
    this.#eventCursor = head.eventId;
    this.#timer = setInterval(() => this.poke(), this.#pollMs);
    this.#timer.unref();
    // Hints that arrived while the ring was loading.
    this.hint(this.#wanted);
  }

  #append(frame: BallFrame): void {
    this.#ring.push(frame);
    if (this.#ring.length > this.#ringSize) this.#ring.shift();
    this.#head = frame.seq;
    for (const subscriber of this.#subscribers) subscriber.raise(frame.seq);
    if (frame.overClosed) this.#refreshRanks();
  }

  async #fill(): Promise<void> {
    try {
      while (this.#head < this.#wanted) {
        const from = this.#head + 1;
        const frames = await this.#source.balls(from, Math.min(this.#wanted, from + CHUNK - 1));
        // A hint can run ahead of what this read can see. The next poll tries again.
        if (frames.length === 0) return;
        for (const frame of frames) if (frame.seq === this.#head + 1) this.#append(frame);
      }
    } catch (error) {
      this.#logFailure(error);
    } finally {
      this.#filling = null;
    }
  }

  #pullEvents(upTo: number): void {
    if (upTo > this.#eventsWanted) this.#eventsWanted = upTo;
    if (this.#eventCursor < this.#eventsWanted) this.#pulling ??= this.#pull();
  }

  async #pull(): Promise<void> {
    try {
      while (this.#eventCursor < this.#eventsWanted) {
        const events = await this.#source.events(this.#eventCursor);
        for (const event of events) {
          this.#eventCursor = event.id;
          this.#broadcast(event.json);
        }
        // Trimmed events are gone for good, so step over them.
        if (events.length === 0) this.#eventCursor = this.#eventsWanted;
      }
    } catch (error) {
      this.#logFailure(error);
    } finally {
      this.#pulling = null;
    }
  }

  #refreshRanks(): void {
    this.#ranksDirty = true;
    this.#ranking ??= (async () => {
      while (this.#ranksDirty) {
        this.#ranksDirty = false;
        this.#broadcast(await this.#source.leaderboard());
      }
    })()
      .catch(this.#logFailure)
      .finally(() => {
        this.#ranking = null;
      });
  }

  #broadcast(json: string): void {
    const data = Buffer.from(json);
    for (const subscriber of this.#subscribers) subscriber.deliver(data);
  }

  #logFailure = (error: unknown): void => {
    this.log.warn({ err: error, matchId: this.matchId }, 'room read failed, will retry');
  };
}
