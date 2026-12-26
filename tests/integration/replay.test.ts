import type { BallEvent, StoredBall } from '@krikbuzz/contracts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { call, listen, refusedUpgrade } from '../helpers/client.ts';
import { bowl, createMatch } from '../helpers/database.ts';
import { ball, fixtureOutcomes } from '../helpers/fixtures.ts';
import type { TestServer } from '../helpers/server.ts';
import { startTestServer } from '../helpers/server.ts';

// T06 over real sockets and real storage. `bowl` commits straight to the database without telling
// the hub, exactly as another replica would, so every live ball here also tests the repair poll.

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

const history = async (matchId: string, since: number) =>
  (
    await call<{ balls: StoredBall[] }>(
      server.base,
      'GET',
      `/api/matches/${matchId}/balls?since=${since}`,
    )
  ).body.balls;

describe('reconnecting', () => {
  test('missed balls arrive in order before live ones', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, fixtureOutcomes.slice(0, 6));
    const fan = listen(server.base, matchId, 3);
    const bowling = bowl(server.pool, matchId, fixtureOutcomes.slice(6, 8));
    await fan.untilSeq(8);
    await bowling;
    expect(fan.seqs()).toEqual([4, 5, 6, 7, 8]);
    await fan.close();
  });

  test('a ball that nobody announced is found by the poll, even if it is the last one', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, fixtureOutcomes.slice(0, 6));
    const fan = listen(server.base, matchId, 6);
    await fan.until(() => fan.events.some((event) => event.type === 'sync'));
    const committed = Date.now();
    await bowl(server.pool, matchId, [ball('legal', 1)]);
    await fan.untilSeq(7);
    expect(Date.now() - committed).toBeLessThan(1000);
    expect(fan.seqs()).toEqual([7]);
    await fan.close();
  });

  test('a fan who is already up to date gets no old balls, just sync', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, fixtureOutcomes);
    const fan = listen(server.base, matchId, 11);
    await fan.until(() => fan.events.length > 0);
    expect(fan.events).toEqual([{ type: 'sync', matchId, throughSeq: 11 }]);
    await fan.close();
  });

  test('without since, a fan starts from the next ball', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, fixtureOutcomes.slice(0, 5));
    const fan = listen(server.base, matchId);
    await fan.until(() => fan.events.some((event) => event.type === 'sync'));
    await bowl(server.pool, matchId, fixtureOutcomes.slice(5, 7));
    await fan.untilSeq(7);
    expect(fan.seqs()).toEqual([6, 7]);
    await fan.close();
  });

  test('replay runs across a game boundary without a gap', async () => {
    const matchId = await createMatch(server.pool);
    // Sixty wickets and dots finish both innings of one game quickly: ten wickets each.
    const wickets = Array.from({ length: 10 }, () => ball('bowled'));
    await bowl(server.pool, matchId, [ball('legal', 4), ...wickets, ...wickets, ball('legal', 1)]);
    const fan = listen(server.base, matchId, 0);
    await fan.untilSeq(22);
    expect(fan.seqs()).toEqual(range(1, 22));
    const [last, first] = fan.balls().slice(-2);
    expect(last?.phase).toBe('cycle_over');
    expect(first?.cycleId).toBe((last?.cycleId ?? 0) + 1);
    await fan.close();
  });

  test('live, replayed and HTTP balls are the same record', async () => {
    const matchId = await createMatch(server.pool);
    const live = listen(server.base, matchId, 0);
    await bowl(server.pool, matchId, fixtureOutcomes);
    await live.untilSeq(11);
    const replayed = listen(server.base, matchId, 0);
    await replayed.untilSeq(11);
    expect(replayed.balls()).toEqual(live.balls());
    const overHttp: BallEvent[] = (await history(matchId, 0)).map(
      ({ commentary: _, ...rest }) => rest,
    );
    expect(overHttp).toEqual(live.balls());
    await Promise.all([live.close(), replayed.close()]);
  });

  test('forty fans dropping and returning at different points all end up complete', async () => {
    const matchId = await createMatch(server.pool);
    const outcomes = Array.from({ length: 60 }, (_, index) => ball('legal', index % 3));
    const bowling = bowl(server.pool, matchId, outcomes);
    const received = await Promise.all(
      range(1, 40).map(async (index) => {
        const seen: number[] = [];
        // Each fan drops the line a few times and resumes from the last ball they applied.
        for (const stop of [10 + (index % 7), 25 + (index % 11), 60]) {
          const fan = listen(server.base, matchId, seen.at(-1) ?? 0);
          await fan.untilSeq(stop);
          seen.push(...fan.seqs().filter((seq) => seq <= stop));
          await fan.close();
        }
        return seen;
      }),
    );
    await bowling;
    for (const seen of received) expect(seen).toEqual(range(1, 60));
  });
});

describe('rooms', () => {
  test('a ball reaches only the fans of its own match', async () => {
    const [one, two] = await Promise.all([createMatch(server.pool), createMatch(server.pool)]);
    const fans = [listen(server.base, one, 0), listen(server.base, two, 0)] as const;
    await bowl(server.pool, one, [ball('legal', 4)]);
    await bowl(server.pool, two, [ball('legal', 6)]);
    await Promise.all(fans.map((fan) => fan.untilSeq(1)));
    expect(fans[0].balls().map((event) => event.matchId)).toEqual([one]);
    expect(fans[1].balls().map((event) => event.matchId)).toEqual([two]);
    await Promise.all(fans.map((fan) => fan.close()));
  });

  test('stopping the server tells fans to come back, and another replica carries on', async () => {
    const matchId = await createMatch(server.pool);
    const other = await server.replica();
    await bowl(server.pool, matchId, fixtureOutcomes.slice(0, 4));
    const before = listen(other.base, matchId, 0);
    await before.untilSeq(4);
    await other.close();
    expect((await before.closed).code).toBe(1012);
    await bowl(server.pool, matchId, fixtureOutcomes.slice(4, 6));
    const after = listen(server.base, matchId, before.seqs().at(-1));
    await after.untilSeq(6);
    expect([...before.seqs(), ...after.seqs()]).toEqual(range(1, 6));
    await after.close();
  });
});

describe('refusals', () => {
  test('a cursor from the future gets a reset and its own close code', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, fixtureOutcomes.slice(0, 3));
    const fan = listen(server.base, matchId, 50);
    expect((await fan.closed).code).toBe(4409);
    expect(fan.events).toEqual([{ type: 'reset', matchId, headSeq: 3 }]);
  });

  test.each([
    ['a negative cursor', '/ws?matchId=demo&since=-1', {}, 400],
    ['a fractional cursor', '/ws?matchId=demo&since=1.5', {}, 400],
    ['no match id', '/ws?since=0', {}, 400],
    ['an unknown match', '/ws?matchId=nope&since=0', {}, 404],
    ['another path', '/socket', {}, 404],
    ['a page on another site', '/ws?matchId=demo', { origin: 'https://evil.example' }, 403],
    ['a local page', '/ws?matchId=demo', { origin: 'http://localhost:5173' }, 101],
  ])('%s', async (_, path, headers, status) => {
    expect(await refusedUpgrade(server.base, path, headers)).toBe(status);
  });
});

test('history is complete past one chunk and is never capped', async () => {
  const matchId = await createMatch(server.pool);
  const outcomes = Array.from({ length: 620 }, (_, index) => ball('legal', index % 2));
  await bowl(server.pool, matchId, outcomes);
  expect((await history(matchId, 0)).map((entry) => entry.seq)).toEqual(range(1, 620));
  expect((await history(matchId, 497)).map((entry) => entry.seq)).toEqual(range(498, 620));
  expect(await history(matchId, 620)).toEqual([]);
  expect(await history(matchId, 9999)).toEqual([]);
  const fan = listen(server.base, matchId, 0);
  await fan.untilSeq(620);
  expect(fan.seqs()).toEqual(range(1, 620));
  await fan.close();
});
