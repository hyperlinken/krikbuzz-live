import type {
  AuthResponse,
  Bucket,
  LeaderboardEvent,
  LeaderboardRow,
  OwnPredictions,
  Prediction,
} from '@krikbuzz/contracts';
import { BUCKETS } from '@krikbuzz/contracts';
import type { Outcome } from '@krikbuzz/cricket';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { settleOver } from '../../apps/server/src/predictions/settle.ts';
import { call, listen, newFan } from '../helpers/client.ts';
import { bowl, createMatch } from '../helpers/database.ts';
import { ball, FIXTURE_CYCLE, vectors } from '../helpers/fixtures.ts';
import type { TestServer } from '../helpers/server.ts';
import { startTestServer } from '../helpers/server.ts';

// T07: picks for the next over, the lock, scoring and ranks.

let server: TestServer;
let fans: AuthResponse[];
beforeAll(async () => {
  server = await startTestServer();
  fans = await Promise.all(['Asha', 'Binu', 'Chetan'].map((name) => newFan(server.base, name)));
});
afterAll(() => server.close());

const pick = (
  matchId: string,
  fan: AuthResponse | undefined,
  body: { innings: number; over: number; bucket: string },
  headers: Record<string, string> = {},
) =>
  call<{ prediction: Prediction }>(server.base, 'POST', `/api/matches/${matchId}/predictions`, {
    token: fan?.token,
    body,
    headers,
  });
const board = async (matchId: string, query = '') =>
  (
    await call<{ leaderboard: LeaderboardRow[]; cycleId: number }>(
      server.base,
      'GET',
      `/api/matches/${matchId}/leaderboard${query}`,
    )
  ).body;
const mine = async (matchId: string, fan: AuthResponse | undefined) =>
  (
    await call<OwnPredictions>(server.base, 'GET', `/api/matches/${matchId}/predictions/me`, {
      token: fan?.token,
    })
  ).body;

/** Six legal balls worth exactly `runs`. */
function overOf(runs: number): Outcome[] {
  const balls: Outcome[] = [];
  let left = runs;
  for (let i = 0; i < 6; i += 1) {
    const next = [6, 4, 3, 2, 1, 0].find((value) => value <= left) ?? 0;
    balls.push(ball('legal', next));
    left -= next;
  }
  if (left !== 0) throw new Error(`cannot make ${runs}`);
  return balls;
}
const over1 = (bucket: Bucket) => ({ innings: 1, over: 1, bucket });

describe('the lock', () => {
  test('over 1 is open until its first ball, even when that ball is a wide', async () => {
    const matchId = await createMatch(server.pool);
    const made = await pick(matchId, fans[0], over1('6-10'));
    expect(made.status).toBe(201);
    expect(made.body.prediction).toMatchObject({
      cycleId: FIXTURE_CYCLE,
      innings: 1,
      over: 1,
      bucket: '6-10',
      status: 'pending',
      points: null,
    });
    await bowl(server.pool, matchId, [ball('wide')]);
    const late = await pick(matchId, fans[1], over1('6-10'));
    expect([late.status, late.body.error.code]).toEqual([409, 'OVER_LOCKED']);
    expect((await pick(matchId, fans[1], { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
  });

  test('only the next over is open', async () => {
    const matchId = await createMatch(server.pool);
    for (const target of [
      { innings: 1, over: 2 },
      { innings: 1, over: 20 },
      { innings: 2, over: 1 },
    ]) {
      const early = await pick(matchId, fans[0], { ...target, bucket: '0-5' });
      expect([early.status, early.body.error.code]).toEqual([409, 'OVER_NOT_OPEN']);
    }
  });

  test('twenty simultaneous picks from one fan leave exactly one', async () => {
    const matchId = await createMatch(server.pool);
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, i) => pick(matchId, fans[0], over1(BUCKETS[i % 3] ?? '0-5'))),
    );
    expect(replies.filter((reply) => reply.status === 201)).toHaveLength(1);
    const refused = replies.filter((reply) => reply.status !== 201);
    expect(refused.every((r) => r.status === 409 && r.body.error.code === 'DUPLICATE_PICK')).toBe(
      true,
    );
    expect((await mine(matchId, fans[0])).predictions).toHaveLength(1);
  });

  test('a pick racing the first ball either counts for the over or is refused', async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const matchId = await createMatch(server.pool);
        const [reply] = await Promise.all([
          pick(matchId, fans[0], over1('0-5')),
          bowl(server.pool, matchId, [ball('legal', 1)]),
        ]);
        const { rows } = await server.pool.query<{ early: boolean }>(
          `SELECT p.submitted_at < b.occurred_at AS early
           FROM balls b LEFT JOIN predictions p USING (match_id)
           WHERE b.match_id = $1 AND b.seq = 1`,
          [matchId],
        );
        return { status: reply.status, early: rows[0]?.early ?? null };
      }),
    );
    for (const { status, early } of outcomes) {
      expect(status === 201 ? early === true : status === 409 && early === null).toBe(true);
    }
  });

  test('a pick made on a stale page is refused when a new game has begun', async () => {
    const matchId = await createMatch(server.pool);
    const stale = await pick(matchId, fans[0], over1('0-5'), {
      'x-expected-cycle': String(FIXTURE_CYCLE - 1),
    });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'STALE_CYCLE']);
    const current = await pick(matchId, fans[0], over1('0-5'), {
      'x-expected-cycle': String(FIXTURE_CYCLE),
    });
    expect(current.status).toBe(201);
  });

  test.each([
    ['an unknown bucket', { innings: 1, over: 1, bucket: '5-10' }],
    ['an en dash in the bucket', { innings: 1, over: 1, bucket: '0–5' }],
    ['a third innings', { innings: 3, over: 1, bucket: '0-5' }],
    ['over 21', { innings: 1, over: 21, bucket: '0-5' }],
    ['an over sent as text', { innings: 1, over: '1', bucket: '0-5' }],
  ])('%s is a 400', async (_, body) => {
    const reply = await call(server.base, 'POST', '/api/matches/demo/predictions', {
      token: fans[0]?.token,
      body,
    });
    expect(reply.status).toBe(400);
  });
});

describe('scoring', () => {
  test.each(vectors.bucketEdges)('$runs runs land in $bucket for every pick', async ({ runs }) => {
    const matchId = await createMatch(server.pool);
    await Promise.all(BUCKETS.map((bucket, i) => pick(matchId, fans[i], over1(bucket))));
    await bowl(server.pool, matchId, overOf(runs));
    const actual = BUCKETS.indexOf(
      vectors.bucketEdges.find((e) => e.runs === runs)?.bucket ?? '0-5',
    );
    const { leaderboard } = await board(matchId);
    BUCKETS.forEach((_, chosen) => {
      const row = leaderboard.find((entry) => entry.userId === fans[chosen]?.user.id);
      expect(row?.points).toBe(vectors.scoringMatrix.points[chosen]?.[actual]);
    });
  });

  test('extras count towards the over', async () => {
    const matchId = await createMatch(server.pool);
    await pick(matchId, fans[0], over1('6-10'));
    // Two wides, a no-ball with one off the bat and two twos make eight.
    await bowl(server.pool, matchId, [
      ball('wide'),
      ball('wide'),
      ball('no_ball', 1),
      ball('legal', 2),
      ball('legal', 2),
      ...Array.from({ length: 4 }, () => ball('legal')),
    ]);
    const { predictions, rank } = await mine(matchId, fans[0]);
    expect(predictions[0]).toMatchObject({ status: 'scored', points: 10, actualRuns: 8 });
    expect(rank).toMatchObject({ rank: 1, points: 10, exactHits: 1 });
  });

  test('settling twice awards nothing twice', async () => {
    const matchId = await createMatch(server.pool);
    await pick(matchId, fans[0], over1('0-5'));
    await bowl(server.pool, matchId, overOf(3));
    const before = await board(matchId);
    const key = { matchId, cycleId: FIXTURE_CYCLE, innings: 1, over: 1 } as const;
    expect(await settleOver(server.pool, key, 3)).toBe(0);
    expect(await settleOver(server.pool, key, 20)).toBe(0);
    expect(await board(matchId)).toEqual(before);
  });

  test('ranks go by points, then exact hits, and a tie is always broken the same way', async () => {
    const matchId = await createMatch(server.pool);
    const plan: Array<[Bucket, Bucket, Bucket]> = [
      ['0-5', '6-10', '0-5'],
      ['0-5', '6-10', '0-5'],
      ['11+', '6-10', '0-5'],
      ['0-5', '6-10', '6-10'],
    ];
    for (const [index, buckets] of plan.entries()) {
      await Promise.all(
        buckets.map((bucket, i) => pick(matchId, fans[i], { innings: 1, over: index + 1, bucket })),
      );
      await bowl(server.pool, matchId, overOf(2));
    }
    const { leaderboard } = await board(matchId);
    expect(leaderboard.map(({ name, points, exactHits }) => [name, points, exactHits])).toEqual([
      ['Chetan', 33, 3],
      ['Asha', 30, 3],
      ['Binu', 12, 0],
    ]);
    expect(leaderboard.map((row) => row.rank)).toEqual([1, 2, 3]);
  });
});

describe('innings and game boundaries', () => {
  const allOut = (balls: number) => [
    ...Array.from({ length: balls - 10 }, () => ball('legal')),
    ...Array.from({ length: 10 }, () => ball('bowled')),
  ];

  test('an innings that ends early scores the over in progress and voids the unstarted one', async () => {
    const matchId = await createMatch(server.pool);
    await pick(matchId, fans[0], over1('0-5'));
    // Ten wickets end the innings on ball 10, four balls into over 2.
    await bowl(server.pool, matchId, allOut(10).slice(0, 1));
    await pick(matchId, fans[0], { innings: 1, over: 2, bucket: '0-5' });
    await bowl(server.pool, matchId, allOut(10).slice(1, 7));
    await pick(matchId, fans[0], { innings: 1, over: 3, bucket: '0-5' });
    await bowl(server.pool, matchId, allOut(10).slice(7));
    const { predictions } = await mine(matchId, fans[0]);
    expect(predictions.map(({ over, status, points }) => [over, status, points])).toEqual([
      [3, 'void', null],
      [2, 'scored', 10],
      [1, 'scored', 10],
    ]);
    const next = await pick(matchId, fans[0], { innings: 2, over: 1, bucket: '0-5' });
    expect(next.status).toBe(201);
  });

  test('a new game starts a new table and the old one stays readable', async () => {
    const matchId = await createMatch(server.pool);
    await pick(matchId, fans[0], over1('0-5'));
    await bowl(server.pool, matchId, [ball('legal', 1), ...allOut(10), ...allOut(10)]);
    const early = await pick(matchId, fans[0], over1('11+'));
    expect(early.body.prediction.cycleId).toBe(FIXTURE_CYCLE + 1);
    await bowl(server.pool, matchId, [ball('legal')]);
    expect(await board(matchId)).toMatchObject({ cycleId: FIXTURE_CYCLE + 1, leaderboard: [] });
    const old = await board(matchId, `?cycleId=${FIXTURE_CYCLE}`);
    expect(old.leaderboard).toMatchObject([{ name: 'Asha', points: 10 }]);
    const { predictions } = await mine(matchId, fans[0]);
    expect(predictions.map((p) => p.cycleId)).toEqual([FIXTURE_CYCLE + 1, FIXTURE_CYCLE]);
  });
});

test('fans watching see new ranks as soon as an over closes', async () => {
  const matchId = await createMatch(server.pool);
  const fan = listen(server.base, matchId, 0);
  await fan.until(() => fan.events.some((event) => event.type === 'sync'));
  await pick(matchId, fans[1], over1('11+'));
  await bowl(server.pool, matchId, overOf(14));
  const isRanks = (event: { type: string }): event is LeaderboardEvent =>
    event.type === 'leaderboard';
  await fan.until(() => fan.events.some(isRanks));
  const event = fan.events.find(isRanks);
  expect(event).toMatchObject({ matchId, cycleId: FIXTURE_CYCLE, asOfSeq: 6 });
  expect(event?.rows).toEqual((await board(matchId)).leaderboard);
  expect(event?.rows[0]).toMatchObject({ rank: 1, name: 'Binu', points: 10, exactHits: 1 });
  await fan.close();
});
