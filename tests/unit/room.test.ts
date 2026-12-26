import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../apps/server/src/log.ts';
import type { BallFrame, Peer, RoomSource } from '../../apps/server/src/realtime/room.ts';
import { Room } from '../../apps/server/src/realtime/room.ts';
import { vectors } from '../helpers/fixtures.ts';

const frame = (seq: number): BallFrame => ({
  seq,
  overClosed: seq % 6 === 0,
  data: Buffer.from(JSON.stringify({ type: 'ball', seq })),
});

/** Durable storage under the test's control: rows can be committed and reads held open. */
class FakeSource implements RoomSource {
  committed = 0;
  eventLog: Array<{ id: number; json: string }> = [];
  reads: Array<[number, number]> = [];
  gate: Promise<void> | null = null;
  open: () => void = () => {};
  failNext = false;

  hold() {
    this.gate = new Promise((resolve) => {
      this.open = () => {
        this.gate = null;
        resolve();
      };
    });
  }

  async head() {
    return { seq: this.committed, eventId: this.eventLog.at(-1)?.id ?? 0 };
  }

  async balls(from: number, to: number) {
    this.reads.push([from, to]);
    if (this.failNext) {
      this.failNext = false;
      throw new Error('connection reset');
    }
    const upper = Math.min(to, this.committed);
    if (this.gate) await this.gate;
    return Array.from({ length: Math.max(0, upper - from + 1) }, (_, i) => frame(from + i));
  }

  async events(afterId: number) {
    return this.eventLog.filter((event) => event.id > afterId);
  }

  async leaderboard() {
    return JSON.stringify({ type: 'leaderboard', asOfSeq: this.committed });
  }
}

class FakePeer implements Peer {
  bufferedAmount = 0;
  messages: Array<{ type: string; seq?: number; [key: string]: unknown }> = [];
  closed: number | null = null;
  onSend: (() => void) | null = null;

  send(data: Buffer | string) {
    this.messages.push(JSON.parse(data.toString()));
    this.onSend?.();
  }

  close(code: number) {
    this.closed = code;
  }

  get seqs() {
    return this.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
  }

  of(type: string) {
    return this.messages.filter((m) => m.type === type);
  }
}

const rooms: Room[] = [];
afterEach(() => {
  for (const room of rooms.splice(0)) room.close();
});

function setup(committed: number, options: Partial<ConstructorParameters<typeof Room>[0]> = {}) {
  const source = new FakeSource();
  source.committed = committed;
  const room = new Room({
    matchId: 'demo',
    source,
    log: createLogger('silent', 'test'),
    pollMs: 15,
    ...options,
  });
  rooms.push(room);
  return { source, room, peer: new FakePeer() };
}

const settle = () => sleep(60);
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('T06 replay fixtures', () => {
  // A ring of one forces every older ball through storage, where the test can hold the read open.
  for (const ringSize of [1, 256]) {
    it.each(vectors.replay)(`$id with a ring of ${ringSize}`, async (scenario) => {
      const { source, room, peer } = setup(scenario.headAtRead, { ringSize });
      await room.join(new FakePeer(), null);
      source.hold();
      const joining = room.join(peer, scenario.since);
      await sleep(5);
      for (const seq of scenario.commitDuringReplay) source.committed = seq;
      for (const seq of scenario.wakeups) room.hint(seq);
      source.open();
      await joining;
      await settle();
      expect(peer.seqs).toEqual(scenario.expectedBallSeqs);
      expect(peer.of('sync')).toHaveLength(1);
    });
  }
});

describe('ordering under pressure', () => {
  it('counts a ball that commits between joining and the first head read', async () => {
    const { source, room, peer } = setup(43, { ringSize: 1 });
    const joining = room.join(peer, 40);
    source.committed = 44;
    room.hint(44);
    room.hint(44);
    await joining;
    await settle();
    expect(peer.seqs).toEqual([41, 42, 43, 44]);
  });

  it('keeps live balls behind a replay that is still being sent', async () => {
    const { source, room, peer } = setup(600);
    const joining = room.join(peer, 0);
    for (let seq = 601; seq <= 640; seq += 1) {
      source.committed = seq;
      room.offer(frame(seq));
      if (seq % 10 === 0) await sleep(1);
    }
    await joining;
    await settle();
    expect(peer.seqs).toEqual(range(1, 640));
    // Catching up can happen between two live balls, so the sync may land before the last one.
    // It must still sit exactly after the balls it covers.
    expect(peer.of('sync')).toHaveLength(1);
    const at = peer.messages.findIndex((message) => message.type === 'sync');
    expect(peer.messages[at]?.throughSeq).toBe(peer.messages[at - 1]?.seq);
  });

  it('reads each new ball once however many fans are watching', async () => {
    const { source, room } = setup(10);
    const peers = Array.from({ length: 40 }, () => new FakePeer());
    await Promise.all(peers.map((peer) => room.join(peer, 10)));
    source.reads = [];
    source.committed = 12;
    room.hint(12);
    await settle();
    expect(source.reads).toEqual([[11, 12]]);
    for (const peer of peers) expect(peer.seqs).toEqual([11, 12]);
  });

  it('serves a reconnect storm from one read per chunk', async () => {
    const { source, room } = setup(1100);
    await room.join(new FakePeer(), null);
    source.reads = [];
    const peers = Array.from({ length: 30 }, () => new FakePeer());
    await Promise.all(peers.map((peer) => room.join(peer, 100)));
    await settle();
    // The last chunk is cut short by the balls in memory, and is shared all the same.
    expect(source.reads).toEqual([
      [1, 256],
      [257, 512],
      [513, 768],
      [769, 844],
    ]);
    for (const peer of peers) expect(peer.seqs).toEqual(range(101, 1100));
  });

  it('finds the last ball by itself when every notification is lost', async () => {
    const { source, room, peer } = setup(5);
    await room.join(peer, 5);
    source.committed = 6;
    await settle();
    expect(peer.seqs).toEqual([6]);
  });
});

describe('failures', () => {
  it('recovers a failed live read on the next poll', async () => {
    const { source, room, peer } = setup(5);
    await room.join(peer, 5);
    source.failNext = true;
    source.committed = 7;
    room.hint(7);
    await settle();
    expect(peer.seqs).toEqual([6, 7]);
    expect(peer.closed).toBeNull();
  });

  it('closes a socket with a retry code when its history cannot be read', async () => {
    const { source, room, peer } = setup(600);
    await room.join(new FakePeer(), null);
    source.failNext = true;
    await room.join(peer, 0);
    await settle();
    expect(peer.closed).toBe(1013);
    const retry = new FakePeer();
    await room.join(retry, 0);
    await settle();
    expect(retry.seqs).toEqual(range(1, 600));
  });

  it('tells a client whose cursor is ahead of the match to start again', async () => {
    const { room, peer } = setup(20);
    await room.join(peer, 21);
    expect(peer.messages).toEqual([{ type: 'reset', matchId: 'demo', headSeq: 20 }]);
    expect(peer.closed).toBe(4409);
    expect(room.size).toBe(0);
  });

  it('accepts a cursor another replica already reached', async () => {
    const { source, room, peer } = setup(20, { pollMs: 60_000 });
    await room.join(new FakePeer(), null);
    source.committed = 22;
    await room.join(peer, 22);
    expect(peer.closed).toBeNull();
    expect(peer.of('sync')).toEqual([{ type: 'sync', matchId: 'demo', throughSeq: 22 }]);
  });

  it('drops a consumer that never drains and keeps the others moving', async () => {
    const { source, room, peer } = setup(5, { highWaterBytes: 1000, drainTimeoutMs: 60 });
    const healthy = new FakePeer();
    await room.join(peer, 5);
    await room.join(healthy, 5);
    peer.onSend = () => {
      peer.bufferedAmount = 5000;
    };
    for (let seq = 6; seq <= 20; seq += 1) {
      source.committed = seq;
      room.offer(frame(seq));
    }
    expect(healthy.seqs).toEqual(range(6, 20));
    await sleep(150);
    expect(peer.closed).toBe(1013);
    expect(peer.seqs.length).toBeLessThan(15);
    expect(room.size).toBe(1);
  });
});

describe('room events', () => {
  it('delivers events in order, once, to fans who are caught up', async () => {
    const { source, room, peer } = setup(5);
    await room.join(peer, 5);
    source.eventLog.push(
      { id: 1, json: '{"type":"chat","n":1}' },
      { id: 2, json: '{"type":"commentary","ballSeq":3}' },
    );
    room.poke();
    room.poke();
    await settle();
    source.eventLog.push({ id: 3, json: '{"type":"chat","n":2}' });
    await settle();
    expect(peer.messages.slice(1)).toEqual([
      { type: 'chat', n: 1 },
      { type: 'commentary', ballSeq: 3 },
      { type: 'chat', n: 2 },
    ]);
  });

  it('sends a second sync to a fan who missed an event while congested', async () => {
    const { source, room, peer } = setup(5, { highWaterBytes: 1000 });
    await room.join(peer, 5);
    peer.bufferedAmount = 5000;
    source.eventLog.push({ id: 1, json: '{"type":"chat","n":1}' });
    await settle();
    expect(peer.of('chat')).toHaveLength(0);
    peer.bufferedAmount = 0;
    source.committed = 6;
    room.offer(frame(6));
    await settle();
    expect(peer.of('sync')).toHaveLength(2);
  });

  it('refreshes the ranks once when an over closes', async () => {
    const { source, room, peer } = setup(5);
    const spy = vi.spyOn(source, 'leaderboard');
    await room.join(peer, 5);
    source.committed = 7;
    room.offer(frame(6));
    room.offer(frame(7));
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(peer.of('leaderboard')).toHaveLength(1);
  });
});
