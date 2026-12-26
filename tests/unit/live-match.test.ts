import type { BallEvent, MatchSnapshot, ServerEvent, StoredBall } from '@krikbuzz/contracts';
import { WS_CLOSE } from '@krikbuzz/contracts';
import { applyBall, describeBall, TEAMS } from '@krikbuzz/cricket';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Feed } from '../../apps/web/src/live/feed.ts';
import {
  applyBalls,
  applyCommentary,
  fromSnapshot,
  recapSince,
} from '../../apps/web/src/live/feed.ts';
import type { LiveMatchDeps, LiveSocket, SavedFeed } from '../../apps/web/src/live/live-match.ts';
import { LiveMatch } from '../../apps/web/src/live/live-match.ts';
import { ball, fixtureOutcomes, playBalls, vectors } from '../helpers/fixtures.ts';

// T06 in the browser: the cursor, the gap buffer and reconnecting, without a server.

const { balls } = playBalls([
  ...fixtureOutcomes,
  ...Array.from({ length: 40 }, (_, index) => ball('legal', index % 3)),
]);
const at = (seq: number) => balls[seq - 1] as BallEvent;
const upTo = (from: number, to: number) => balls.slice(from - 1, to);
const stored = (event: BallEvent): StoredBall => ({
  ...event,
  commentary: { text: describeBall(event), source: 'feed' },
});

function snapshotAt(seq: number): MatchSnapshot {
  const last = seq === 0 ? undefined : at(seq);
  return {
    matchId: 'demo',
    lastSeq: seq,
    cycleId: 7,
    teams: [...TEAMS],
    scorecard: upTo(1, seq).reduce<MatchSnapshot['scorecard']>(
      (card, event) => applyBall(card, event),
      null,
    ),
    recentBalls: upTo(1, seq).map(stored),
    openPrediction: last?.openPrediction ?? { cycleId: 7, innings: 1, over: 1 },
    previousGame: null,
    summaries: [],
    ballIntervalMs: 2400,
    idlePauseMinutes: 0,
  };
}
const feedAt = (seq: number): Feed => fromSnapshot(snapshotAt(seq));
const shown = (feed: Feed | null) => feed?.balls.map((entry) => entry.seq);

describe('the feed reducer', () => {
  test('the reference merge: early, repeated and repaired balls each count once', () => {
    const { appliedThrough, inboundBallSeqs, repairHTTP, lastAppliedSeq } = vectors.clientMerge;
    let feed = feedAt(appliedThrough);
    for (const seq of inboundBallSeqs) feed = applyBalls(feed, [at(seq)]);
    expect(feed.lastSeq).toBe(appliedThrough);
    expect(feed.early.map((entry) => entry.seq)).toEqual([7, 8]);
    feed = applyBalls(feed, repairHTTP.map(at));
    expect(feed.lastSeq).toBe(lastAppliedSeq);
    expect(shown(feed)?.slice(appliedThrough)).toEqual(vectors.clientMerge.expectedApplyOrder);
    expect(feed.scorecard).toEqual(feedAt(lastAppliedSeq).scorecard);

    const line = { text: 'Six! Dev clears the rope.', source: 'ai' } as const;
    const patched = applyCommentary(
      feed,
      new Map([[vectors.clientMerge.lateCommentaryBallSeq, line]]),
    );
    expect(patched.lastSeq).toBe(vectors.clientMerge.lastAppliedAfterCommentary);
    expect(patched.balls).toHaveLength(feed.balls.length);
    expect(patched.balls[5]?.commentary).toEqual(line);
  });

  test('any order of arrival gives the same score', () => {
    const shuffled = upTo(1, 30).toSorted((a, b) => ((a.seq * 7) % 31) - ((b.seq * 7) % 31));
    let feed = feedAt(0);
    for (const event of [...shuffled, ...shuffled]) feed = applyBalls(feed, [event]);
    expect(feed.early).toEqual([]);
    expect(feed.scorecard).toEqual(feedAt(30).scorecard);
  });

  test('a new game keeps the old result and starts a clean card', () => {
    const wickets = Array.from({ length: 10 }, () => ball('bowled'));
    const game = playBalls([ball('legal', 1), ...wickets, ...wickets, ball('legal', 4)]).balls;
    const feed = applyBalls(feedAt(0), game);
    expect(feed.cycleId).toBe(8);
    expect(feed.previousGame).toEqual({ cycleId: 7, text: game.at(-2)?.result?.text });
    expect(feed.scorecard?.innings).toHaveLength(1);
    expect(feed.scorecard?.innings[0]?.runs).toBe(4);
  });

  test('the recap adds up what was missed, as in the design: 4 balls, 9 runs, 1 wicket', () => {
    const feed = applyBalls(feedAt(5), upTo(6, 9));
    expect(recapSince(feed, 5)).toEqual({ from: 6, to: 9, balls: 4, runs: 9, wickets: 1 });
    expect(recapSince(feed, 9)).toBeNull();
  });
});

class FakeSocket implements LiveSocket {
  onmessage: LiveSocket['onmessage'] = null;
  onclose: LiveSocket['onclose'] = null;
  closed = false;
  since: number;
  constructor(since: number) {
    this.since = since;
  }
  send(...events: Array<ServerEvent>): void {
    for (const event of events) this.onmessage?.({ data: JSON.stringify(event) });
  }
  sync(throughSeq: number): void {
    this.send({ type: 'sync', matchId: 'demo', throughSeq });
  }
  fail(code = 1006): void {
    this.onclose?.({ code });
  }
  close(): void {
    this.closed = true;
  }
}

function setup(options: { saved?: SavedFeed; head?: number } = {}) {
  const sockets: FakeSocket[] = [];
  const saves: SavedFeed[] = [];
  let head = options.head ?? 5;
  let online = true;
  const deps = {
    readState: vi.fn(async () => snapshotAt(head)),
    readBalls: vi.fn(async (since: number) => upTo(since + 1, head).map(stored)),
    openSocket: vi.fn((since: number) => {
      const socket = new FakeSocket(since);
      sockets.push(socket);
      return socket;
    }),
    store: {
      load: async () => options.saved ?? null,
      save: async (saved: SavedFeed) => void saves.push(saved),
    },
    onEvent: vi.fn(),
    onCaughtUp: vi.fn(),
    isOnline: () => online,
  } satisfies LiveMatchDeps;
  const match = new LiveMatch(deps);
  return {
    match,
    deps,
    saves,
    sockets,
    socket: () => sockets.at(-1) as FakeSocket,
    setHead: (seq: number) => {
      head = seq;
    },
    setOnline: (value: boolean) => {
      online = value;
    },
  };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('the connection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('a first visit starts from a snapshot and continues over the socket', async () => {
    const { match, socket, deps } = setup();
    await match.start();
    expect(socket().since).toBe(5);
    socket().send(at(6), at(7));
    socket().sync(7);
    expect(match.getState()).toMatchObject({ link: 'live', recap: null, failures: 0 });
    socket().send(at(8));
    expect(match.getState().feed?.lastSeq).toBe(8);
    expect(match.getState().feed?.scorecard).toEqual(feedAt(8).scorecard);
    expect(deps.onCaughtUp).toHaveBeenCalledTimes(1);
  });

  test('a dropped fan resumes from the last applied ball and gets a recap', async () => {
    const { match, sockets, socket } = setup();
    await match.start();
    socket().sync(5);
    socket().fail();
    expect(match.getState()).toMatchObject({ link: 'reconnecting', failures: 1 });
    expect(match.getState().feed?.lastSeq).toBe(5);
    await vi.advanceTimersByTimeAsync(400);
    expect(sockets).toHaveLength(2);
    expect(socket().since).toBe(5);
    socket().send(at(6), at(7), at(8), at(9));
    // Until it has caught up, the old score stays and says it is old.
    expect(match.getState().link).toBe('reconnecting');
    expect(match.getState().feed?.lastSeq).toBe(5);
    socket().sync(9);
    expect(match.getState()).toMatchObject({
      link: 'live',
      recap: { from: 6, to: 9, balls: 4, runs: 9, wickets: 1 },
    });
  });

  test('a drop halfway through a replay keeps what arrived and asks only for the rest', async () => {
    const { match, socket } = setup();
    await match.start();
    socket().sync(5);
    socket().fail();
    await vi.advanceTimersByTimeAsync(400);
    socket().send(at(6), at(7));
    socket().fail();
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket().since).toBe(7);
    socket().send(at(8), at(9));
    socket().sync(9);
    expect(shown(match.getState().feed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(match.getState().recap).toMatchObject({ from: 6, to: 9, balls: 4 });
  });

  test('a gap is filled over HTTP without counting anything twice', async () => {
    const { match, socket, deps, setHead } = setup();
    await match.start();
    socket().sync(5);
    await settle();
    deps.readBalls.mockClear();
    setHead(8);
    socket().send(at(7), at(5), at(7), at(8));
    expect(match.getState().feed?.lastSeq).toBe(5);
    await settle();
    expect(deps.readBalls.mock.calls).toEqual([[5]]);
    expect(match.getState().feed?.lastSeq).toBe(8);
    expect(match.getState().feed?.scorecard).toEqual(feedAt(8).scorecard);
  });

  test('a gap that HTTP cannot fill makes the socket start again from the gap', async () => {
    const { match, socket, sockets, deps } = setup();
    await match.start();
    socket().sync(5);
    await settle();
    deps.readBalls.mockResolvedValue([]);
    socket().send(at(8));
    await settle();
    expect(sockets).toHaveLength(2);
    expect(socket().since).toBe(5);
  });

  test('an old socket that is still talking is ignored', async () => {
    const { match, sockets, socket } = setup();
    await match.start();
    const old = socket();
    old.sync(5);
    old.fail();
    await vi.advanceTimersByTimeAsync(400);
    old.send(at(6));
    old.fail();
    expect(sockets).toHaveLength(2);
    socket().send(at(6));
    socket().sync(6);
    old.send(at(7));
    expect(match.getState().feed?.lastSeq).toBe(6);
  });

  test('silence is treated as a dead line, because a ball is always due', async () => {
    const { match, sockets, socket } = setup();
    await match.start();
    socket().sync(5);
    await vi.advanceTimersByTimeAsync(7900);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets).toHaveLength(2);
    expect(sockets[0]?.closed).toBe(true);
    expect(match.getState().link).toBe('reconnecting');
  });

  test('retries slow down, stay spread out, and go at once when the network returns', async () => {
    const { match, sockets, socket, setOnline } = setup();
    await match.start();
    socket().sync(5);
    setOnline(false);
    match.lostNetwork();
    expect(match.getState()).toMatchObject({ link: 'reconnecting', online: false });
    const waits: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const started = Date.now();
      const count = sockets.length;
      while (sockets.length === count) await vi.advanceTimersByTimeAsync(20);
      waits.push(Date.now() - started);
      socket().fail();
    }
    expect(waits[0]).toBeLessThanOrEqual(400);
    expect(Math.max(...waits)).toBeLessThanOrEqual(15_020);
    expect(Math.min(...waits.slice(-2))).toBeGreaterThanOrEqual(5000);
    const count = sockets.length;
    setOnline(true);
    match.resume();
    await settle();
    expect(sockets).toHaveLength(count + 1);
  });

  test('a saved score is shown first and then brought up to date', async () => {
    const saved = { feed: feedAt(5), asOf: Date.now() - 60_000 };
    const { match, deps, socket } = setup({ saved, head: 20 });
    await match.start();
    expect(match.getState()).toMatchObject({ link: 'reconnecting', asOf: saved.asOf });
    expect(match.getState().feed?.lastSeq).toBe(5);
    expect(deps.readState).not.toHaveBeenCalled();
    expect(socket().since).toBe(5);
  });

  test('after a long absence it takes a fresh snapshot instead of hours of balls', async () => {
    const saved = { feed: feedAt(5), asOf: Date.now() - 3_600_000 };
    const { match, deps, socket } = setup({ saved, head: 50 });
    await match.start();
    expect(deps.readState).toHaveBeenCalledTimes(1);
    expect(socket().since).toBe(50);
    socket().sync(50);
    expect(match.getState().recap).toMatchObject({ balls: 45 });
  });

  test('a reset from the server replaces everything with a snapshot', async () => {
    const saved = { feed: feedAt(40), asOf: Date.now() - 1000 };
    const { match, deps, socket } = setup({ saved, head: 3 });
    await match.start();
    socket().send({ type: 'reset', matchId: 'demo', headSeq: 3 });
    socket().fail();
    await vi.advanceTimersByTimeAsync(400);
    expect(deps.readState).toHaveBeenCalledTimes(1);
    expect(socket().since).toBe(3);
    socket().sync(3);
    expect(match.getState()).toMatchObject({ link: 'live', recap: null });
    expect(match.getState().feed?.lastSeq).toBe(3);
  });

  test('lines written while away are attached after catching up', async () => {
    const { match, socket, deps } = setup();
    await match.start();
    deps.readBalls.mockResolvedValue([
      { ...at(4), commentary: { text: 'Written while away.', source: 'ai' } },
    ]);
    socket().sync(5);
    await settle();
    expect(match.getState().feed?.balls[3]?.commentary.text).toBe('Written while away.');
    expect(shown(match.getState().feed)).toEqual([1, 2, 3, 4, 5]);
  });

  test('the score is saved with its cursor, now and then and when leaving', async () => {
    const { match, socket, saves } = setup();
    await match.start();
    socket().sync(5);
    saves.length = 0;
    socket().send(at(6));
    expect(saves).toHaveLength(0);
    match.stop();
    expect(saves).toHaveLength(1);
    expect(saves[0]?.feed.lastSeq).toBe(6);
    expect(saves[0]?.feed.scorecard?.throughSeq).toBe(6);
    expect(socket().closed).toBe(true);
  });

  test('a connection that is only renewed never looks broken', async () => {
    const { match, sockets, socket } = setup();
    await match.start();
    socket().sync(5);
    const links: string[] = [];
    match.subscribe(() => links.push(match.getState().link));
    socket().fail(WS_CLOSE.renew);
    await settle();
    expect(sockets).toHaveLength(2);
    expect(socket().since).toBe(5);
    socket().send(at(6), at(7), at(8));
    socket().sync(8);
    expect(match.getState()).toMatchObject({ link: 'live', failures: 0, recap: null });
    expect(match.getState().feed?.lastSeq).toBe(8);
    expect(new Set(links)).toEqual(new Set(['live']));
  });

  test('a renewal that fails is an ordinary drop', async () => {
    const { match, socket } = setup();
    await match.start();
    socket().sync(5);
    socket().fail(WS_CLOSE.renew);
    await settle();
    socket().fail();
    expect(match.getState()).toMatchObject({ link: 'reconnecting', failures: 1 });
  });
});

describe('a page nobody is using', () => {
  const MINUTE = 60_000;
  /** Keeps balls coming, as the server does, so that only the idle rule can end the connection. */
  const watchFor = async (socket: () => FakeSocket, ms: number) => {
    for (let passed = 0; passed < ms; passed += 5000) {
      await vi.advanceTimersByTimeAsync(5000);
      if (!socket().closed) socket().sync(5);
    }
  };
  const start = async (idlePauseMinutes: number) => {
    const fan = setup();
    fan.deps.readState.mockResolvedValue({ ...snapshotAt(5), idlePauseMinutes });
    await fan.match.start();
    fan.socket().sync(5);
    return fan;
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('lets go of the match, and comes back at the first touch with what was missed', async () => {
    const { match, sockets, socket } = await start(30);
    await watchFor(socket, 20 * MINUTE);
    match.touch();
    await watchFor(socket, 29 * MINUTE);
    expect(match.getState().link).toBe('live');
    await watchFor(socket, 2 * MINUTE);
    expect(match.getState()).toMatchObject({ link: 'paused', failures: 0 });
    expect(socket().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(sockets).toHaveLength(1);

    match.touch();
    await settle();
    expect(sockets).toHaveLength(2);
    socket().send(at(6), at(7));
    socket().sync(7);
    expect(match.getState()).toMatchObject({ link: 'live', recap: { from: 6, to: 7 } });
  });

  test('a page in the background is let go sooner, and returns when it is seen again', async () => {
    const { match, sockets, socket } = await start(30);
    match.hide();
    await watchFor(socket, 0.5 * MINUTE);
    expect(match.getState().link).toBe('live');
    await watchFor(socket, MINUTE);
    expect(match.getState().link).toBe('paused');
    match.foundNetwork();
    match.lostNetwork();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(sockets).toHaveLength(1);
    match.resume();
    await settle();
    expect(sockets).toHaveLength(2);
  });

  test('stays connected for good where the server does not ask for this', async () => {
    const { match, socket, sockets } = await start(0);
    match.hide();
    await watchFor(socket, 120 * MINUTE);
    expect(match.getState().link).toBe('live');
    expect(sockets).toHaveLength(1);
  });
});
