import type {
  BallEvent,
  ChatEvent,
  LeaderboardEvent,
  MatchSnapshot,
  ServerEvent,
  StoredBall,
} from '@krikbuzz/contracts';
import { WS_CLOSE } from '@krikbuzz/contracts';
import type { Feed, Recap } from './feed.ts';
import {
  addEarlier,
  applyBalls,
  applyCommentary,
  applySummary,
  fromSnapshot,
  recapSince,
} from './feed.ts';

/** Beyond this, a fresh snapshot is quicker than replaying every ball to a phone. */
const REPLAY_LIMIT = 250;
/** Recent rows whose AI line may have been written while this fan was not connected. */
const COMMENTARY_LOOKBACK = 40;
/** One ball needs no recap. After hours away, the number of balls says nothing useful. */
const RECAP = { min: 2, max: REPLAY_LIMIT };
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 10_000;
const SAVE_EVERY_MS = 10_000;
/** Where unwatched pages are let go, one that cannot even be seen is let go this soon. */
const HIDDEN_PAUSE_MS = 60_000;

export interface SavedFeed {
  feed: Feed;
  asOf: number;
}

/** The part of a browser WebSocket used here. */
export interface LiveSocket {
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  close: () => void;
}

export interface LiveMatchDeps {
  readState: () => Promise<MatchSnapshot>;
  readBalls: (since: number) => Promise<StoredBall[]>;
  openSocket: (since: number) => LiveSocket;
  store: {
    load: () => Promise<SavedFeed | null>;
    save: (saved: SavedFeed) => Promise<void>;
  };
  /** Chat and ranks belong to other parts of the page. */
  onEvent: (event: ChatEvent | LeaderboardEvent) => void;
  /** Runs each time the feed catches up, so that anything else missed can be fetched. */
  onCaughtUp: () => void;
  isOnline: () => boolean;
}

export interface LiveState {
  feed: Feed | null;
  /** `paused` means that nobody has touched the page for so long that it let go of the match. */
  link: 'connecting' | 'live' | 'reconnecting' | 'paused';
  /** False when the device itself reports that it has no network. */
  online: boolean;
  /** When the score on screen was last known to be current. */
  asOf: number | null;
  recap: Recap | null;
  /** Attempts that have failed in a row. */
  failures: number;
}

/**
 * The page's only connection to a match. It owns the cursor, applies balls through the feed
 * reducer, and recovers from anything by reconnecting with the last ball it has applied.
 */
export class LiveMatch {
  #deps: LiveMatchDeps;
  #state: LiveState;
  #listeners = new Set<() => void>();
  #socket: LiveSocket | null = null;
  /** Goes up with every attempt. Callbacks from an older one see that and do nothing. */
  #generation = 0;
  #inbox: BallEvent[] = [];
  /** The last ball the fan saw before the connection dropped. */
  #seenThrough: number | null = null;
  #needsSnapshot = false;
  #repairing = false;
  #lastMessageAt = 0;
  #lastSavedAt = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #watchdog: ReturnType<typeof setTimeout> | undefined;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #lastTouchAt = Date.now();
  #hidden = false;

  constructor(deps: LiveMatchDeps) {
    this.#deps = deps;
    this.#state = {
      feed: null,
      link: 'connecting',
      online: deps.isOnline(),
      asOf: null,
      recap: null,
      failures: 0,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): LiveState => this.#state;

  /** Shows the saved score at once, if there is one, then goes live from it. */
  async start(): Promise<void> {
    const generation = this.#abandon();
    if (!this.#state.feed) {
      const saved = await this.#deps.store.load().catch(() => null);
      if (generation !== this.#generation) return;
      if (saved) {
        this.#seenThrough = saved.feed.lastSeq;
        this.#set({ feed: saved.feed, asOf: saved.asOf });
      }
    }
    await this.#connect();
  }

  stop(): void {
    this.#abandon();
    clearTimeout(this.#idle);
    this.save();
  }

  /** The fan is looking again, or asked for another try. Do not wait for the next retry. */
  resume(): void {
    this.#hidden = false;
    this.#lastTouchAt = Date.now();
    this.#set({ online: this.#deps.isOnline() });
    const silent = Date.now() - this.#lastMessageAt > this.#silenceLimit();
    if (this.#state.link !== 'live' || silent) void this.#connect();
    else this.#watchIdle();
  }

  /** The fan touched the page. Runs often, so it only notes the time unless the match is paused. */
  touch(): void {
    this.#lastTouchAt = Date.now();
    if (this.#state.link === 'paused') this.resume();
  }

  /** The page went into the background. */
  hide(): void {
    this.#hidden = true;
    this.#lastTouchAt = Date.now();
    this.save();
    this.#watchIdle();
  }

  foundNetwork(): void {
    this.#set({ online: true });
    if (this.#state.link !== 'paused') this.resume();
  }

  /** The device reports no network. It can be wrong, so this still tries to reconnect. */
  lostNetwork(): void {
    this.#set({ online: false });
    if (this.#state.link !== 'paused') this.#drop();
  }

  dismissRecap(): void {
    this.#set({ recap: null });
  }

  /** Keeps the current score on the device, for the next visit or for going offline. */
  save(): void {
    const { feed, asOf } = this.#state;
    if (!feed || asOf === null) return;
    this.#lastSavedAt = Date.now();
    this.#deps.store.save({ feed: { ...feed, early: [] }, asOf }).catch(() => {});
  }

  /** Fetches the part of this game that is older than the rows on screen. */
  async loadEarlier(): Promise<void> {
    const start = this.#state.feed?.scorecard?.innings[0]?.overs[0]?.firstSeq;
    if (start === undefined) return;
    const older = await this.#deps.readBalls(start - 1);
    const { feed } = this.#state;
    if (feed) this.#set({ feed: addEarlier(feed, older) });
  }

  #set(change: Partial<LiveState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** Ends the current attempt. Returns the number of the next one. */
  #abandon(): number {
    clearTimeout(this.#retry);
    clearTimeout(this.#watchdog);
    this.#socket?.close();
    this.#socket = null;
    this.#generation += 1;
    return this.#generation;
  }

  async #connect({ renewing = false } = {}): Promise<void> {
    const generation = this.#abandon();
    const isCurrent = () => generation === this.#generation;
    this.#applyInbox();
    if (!renewing) this.#leaveLive();
    if (!this.#state.feed || this.#needsSnapshot || this.#isFarBehind()) {
      try {
        const snapshot = await this.#deps.readState();
        if (!isCurrent()) return;
        this.#needsSnapshot = false;
        this.#set({ feed: fromSnapshot(snapshot) });
      } catch {
        if (isCurrent()) this.#retryLater();
        return;
      }
    }
    const { feed } = this.#state;
    if (!feed) return;
    this.#watchIdle();
    const socket = this.#deps.openSocket(feed.lastSeq);
    this.#socket = socket;
    this.#expectMessage();
    socket.onmessage = ({ data }) => {
      if (!isCurrent()) return;
      this.#expectMessage();
      this.#receive(JSON.parse(String(data)) as ServerEvent);
    };
    socket.onclose = ({ code }) => {
      if (!isCurrent()) return;
      // The server ends long connections on purpose. Nothing is wrong, so nothing is shown.
      if (code === WS_CLOSE.renew && this.#state.link === 'live') {
        void this.#connect({ renewing: true });
      } else this.#drop();
    };
  }

  #receive(event: ServerEvent): void {
    const { feed, link } = this.#state;
    if (!feed) return;
    switch (event.type) {
      case 'ball':
        this.#inbox.push(event);
        // Replayed balls are applied together, so a long catch-up is one change on screen.
        if (link === 'live') this.#applyInbox();
        break;
      case 'sync':
        this.#caughtUp();
        break;
      case 'commentary':
        this.#set({ feed: applyCommentary(feed, new Map([[event.ballSeq, event]])) });
        break;
      case 'innings_summary':
        this.#set({ feed: applySummary(feed, event) });
        break;
      case 'reset':
        // Our cursor means nothing to this server. The close that follows starts again.
        this.#needsSnapshot = true;
        this.#seenThrough = null;
        break;
      default:
        this.#deps.onEvent(event);
    }
  }

  #applyInbox(): void {
    const balls = this.#inbox.splice(0);
    const { feed } = this.#state;
    if (!feed || balls.length === 0) return;
    const next = applyBalls(feed, balls);
    this.#set({ feed: next, asOf: Date.now() });
    if (next.early.length > 0) void this.#repair();
    if (Date.now() - this.#lastSavedAt > SAVE_EVERY_MS) this.save();
  }

  #caughtUp(): void {
    this.#applyInbox();
    const { feed } = this.#state;
    const recap = feed && this.#seenThrough !== null ? recapSince(feed, this.#seenThrough) : null;
    this.#seenThrough = null;
    this.#set({
      link: 'live',
      online: true,
      asOf: Date.now(),
      failures: 0,
      ...(recap && recap.balls >= RECAP.min && recap.balls <= RECAP.max ? { recap } : {}),
    });
    this.save();
    this.#deps.onCaughtUp();
    void this.#refreshCommentary();
  }

  /** Lines written while this fan was away were never sent to this socket. */
  async #refreshCommentary(): Promise<void> {
    const through = this.#state.feed?.lastSeq ?? 0;
    const balls = await this.#deps
      .readBalls(Math.max(0, through - COMMENTARY_LOOKBACK))
      .catch(() => []);
    const { feed } = this.#state;
    const lines = new Map(balls.map((ball) => [ball.seq, ball.commentary]));
    if (feed) this.#set({ feed: applyCommentary(feed, lines) });
  }

  /** Fills a gap over HTTP. If that does not close it, the socket starts again. */
  async #repair(): Promise<void> {
    if (this.#repairing) return;
    this.#repairing = true;
    const generation = this.#generation;
    const balls = await this.#deps.readBalls(this.#state.feed?.lastSeq ?? 0).catch(() => []);
    this.#repairing = false;
    const { feed } = this.#state;
    if (generation !== this.#generation || !feed) return;
    const next = applyBalls(feed, balls);
    this.#set({ feed: next });
    if (next.early.length > 0) void this.#connect();
  }

  #leaveLive(): void {
    const { feed, link } = this.#state;
    if (link === 'live') this.#seenThrough = feed?.lastSeq ?? null;
    if (feed) this.#set({ link: 'reconnecting' });
  }

  /** The connection is gone. Keeps what arrived, then retries with a growing, random delay. */
  #drop(): void {
    this.#abandon();
    this.#applyInbox();
    this.#leaveLive();
    this.save();
    this.#retryLater();
  }

  /**
   * Some hosts bill for every open socket and only run the match while there is one. A page that
   * nobody has touched for `idlePauseMinutes` lets go of it, and comes back at the first touch.
   */
  #watchIdle(): void {
    clearTimeout(this.#idle);
    const minutes = this.#state.feed?.idlePauseMinutes;
    if (!minutes || this.#state.link === 'paused') return;
    const limit = this.#hidden ? HIDDEN_PAUSE_MS : minutes * 60_000;
    const left = this.#lastTouchAt + limit - Date.now();
    if (left > 0) this.#idle = setTimeout(() => this.#watchIdle(), left);
    else this.#pause();
  }

  #pause(): void {
    this.#abandon();
    this.#applyInbox();
    this.#leaveLive();
    this.#set({ link: 'paused', failures: 0 });
    this.save();
  }

  #retryLater(): void {
    const { failures } = this.#state;
    this.#set({ failures: failures + 1, online: this.#deps.isOnline() });
    const ceiling = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** failures);
    // Spread out, so that a server restart is not followed by everyone at the same instant.
    this.#retry = setTimeout(() => void this.#connect(), ceiling * (0.5 + Math.random()));
  }

  #silenceLimit(): number {
    return Math.max(8000, (this.#state.feed?.ballIntervalMs ?? 0) * 3);
  }

  /** A ball is due every few seconds, so a long silence means the connection is dead. */
  #expectMessage(): void {
    this.#lastMessageAt = Date.now();
    clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => void this.#connect(), this.#silenceLimit());
  }

  #isFarBehind(): boolean {
    const { feed, asOf } = this.#state;
    if (!feed || asOf === null) return false;
    return Date.now() - asOf > REPLAY_LIMIT * feed.ballIntervalMs;
  }
}
