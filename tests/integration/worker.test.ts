import type { CommentaryEvent, InningsSummaryEvent, StoredBall } from '@krikbuzz/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { claimJobs, tidyTables } from '../../apps/server/src/ai/jobs.ts';
import type { Model } from '../../apps/server/src/ai/model.ts';
import { createModel } from '../../apps/server/src/ai/model.ts';
import { Worker } from '../../apps/server/src/ai/worker.ts';
import { loadConfig } from '../../apps/server/src/config.ts';
import { Scheduler } from '../../apps/server/src/match/scheduler.ts';
import { seedMatch } from '../../apps/server/src/match/seed.ts';
import { call, listen } from '../helpers/client.ts';
import { bowl, createMatch, silent } from '../helpers/database.ts';
import { ball, fixtureOutcomes } from '../helpers/fixtures.ts';
import type { TestServer } from '../helpers/server.ts';
import { startTestServer } from '../helpers/server.ts';

// T11 and G2: lines and summaries are written from stored jobs, once each, and never hold up play.

let server: TestServer;
let model: Model | null;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());
beforeEach(async () => {
  // A new one each time, because a model that was told to wait remembers it.
  model = createModel(
    loadConfig({
      DATABASE_URL: 'unused',
      AI_PROVIDER: 'custom',
      AI_BASE_URL: server.provider.url,
      AI_API_KEY: 'k',
      AI_MODEL: 'stub-model',
    }),
  );
  server.provider.answer('commentary');
  server.provider.answer('summary');
  await server.pool.query('DELETE FROM ai_jobs');
});

const newWorker = (
  options: {
    model?: Model | null;
    batchSize?: number;
    isWanted?: () => boolean;
    requestsPerMinute?: number;
  } = {},
) => {
  const chosen = options.model === undefined ? model : options.model;
  return new Worker({
    pool: server.pool,
    model: chosen,
    commentaryModel: chosen,
    log: silent,
    onEvents: () => {},
    isWanted: options.isWanted ?? (() => true),
    // By default a test never has to wait for its next request.
    requestsPerMinute: options.requestsPerMinute ?? Number.POSITIVE_INFINITY,
    batchSize: options.batchSize ?? 20,
    timeoutMs: 400,
  });
};
const feed = async (matchId: string) =>
  (await call<{ balls: StoredBall[] }>(server.base, 'GET', `/api/matches/${matchId}/balls`)).body
    .balls;
const jobs = async (matchId: string) =>
  (
    await server.pool.query<{ seq: number; status: string; attempts: number; last_error: string }>(
      `SELECT seq, status, attempts, last_error FROM ai_jobs
       WHERE match_id = $1 AND kind = 'commentary' ORDER BY seq`,
      [matchId],
    )
  ).rows;
/** Skips the retry delay or the lease, as the passing of time would. */
const later = () =>
  server.pool.query(
    `UPDATE ai_jobs SET next_try_at = now(), lease_until = now() - interval '1 ms'`,
  );

describe('commentary', () => {
  test('every ball gets one AI line about that ball, extras and wickets included', async () => {
    const matchId = await createMatch(server.pool);
    const fan = listen(server.base, matchId, 0);
    await bowl(server.pool, matchId, fixtureOutcomes);
    expect((await feed(matchId)).every((entry) => entry.commentary.source === 'feed')).toBe(true);

    expect(await newWorker().runCommentary()).toBe(true);
    const balls = await feed(matchId);
    expect(balls).toHaveLength(fixtureOutcomes.length);
    for (const { commentary, striker, bowler, kind } of balls) {
      expect(commentary.source).toBe('ai');
      expect(commentary.text.includes(striker) || commentary.text.includes(bowler)).toBe(true);
      if (kind === 'bowled') expect(commentary.text).toMatch(/^Bowled!/);
    }
    const lines = () => fan.events.filter((e): e is CommentaryEvent => e.type === 'commentary');
    await fan.until(() => lines().length === balls.length);
    expect(lines().map(({ ballSeq, text }) => [ballSeq, text])).toEqual(
      balls.map(({ seq, commentary }) => [seq, commentary.text]),
    );
    // A late line is not a ball. It must not disturb the ball order.
    expect(fan.seqs()).toEqual(balls.map((entry) => entry.seq));
    await fan.close();
  });

  test('a rejected line is retried while its neighbours are published', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, [ball('legal', 4), ball('legal', 6)]);
    server.provider.answer('commentary', () => ({
      json: {
        lines: [
          { ref: '1', line: '{striker} finds the rope for four off {bowler}.' },
          { ref: '2', line: '{striker} is bowled by {bowler} for 0.' },
        ],
      },
    }));
    await newWorker().runCommentary();
    expect((await feed(matchId)).map((entry) => entry.commentary.source)).toEqual(['ai', 'feed']);
    expect(await jobs(matchId)).toMatchObject([
      { status: 'done' },
      { status: 'pending', attempts: 1, last_error: 'rejected line' },
    ]);
    server.provider.answer('commentary');
    await later();
    await newWorker().runCommentary();
    expect((await feed(matchId)).map((entry) => entry.commentary.source)).toEqual(['ai', 'ai']);
  });

  test('a line that can never be written is given up on, and the ball keeps its label', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, [ball('legal', 4)]);
    server.provider.answer('commentary', () => ({ content: 'no JSON here' }));
    for (let i = 0; i < 8; i += 1) {
      await newWorker().runCommentary();
      await later();
    }
    expect(await jobs(matchId)).toMatchObject([{ status: 'failed', attempts: 6 }]);
    const [only] = await feed(matchId);
    expect(only?.commentary).toEqual({ source: 'feed', text: expect.stringMatching(/four/i) });
  });

  test('running out of quota waits as told and does not use up attempts', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, [ball('legal', 1)]);
    server.provider.answer('commentary', () => ({ status: 429, retryAfter: 7 }));
    const worker = newWorker();
    await worker.runCommentary();
    expect(await jobs(matchId)).toMatchObject([
      { status: 'pending', attempts: 0, last_error: 'rate_limited' },
    ]);
    const { rows } = await server.pool.query<{ wait: number }>(
      'SELECT EXTRACT(EPOCH FROM next_try_at - now())::float8 AS wait FROM ai_jobs WHERE match_id = $1',
      [matchId],
    );
    expect(rows[0]?.wait).toBeGreaterThan(5);
    expect(rows[0]?.wait).toBeLessThanOrEqual(7);

    // The next ball does not send it straight back to a provider that asked for quiet.
    await bowl(server.pool, matchId, [ball('legal', 2)]);
    expect(await worker.runCommentary()).toBe(false);
    expect(await jobs(matchId)).toMatchObject([{ attempts: 0 }, { attempts: 0 }]);
  });

  test('a small quota can be kept for when someone is watching', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, [ball('legal', 1), ball('legal', 4)]);
    let watching = false;
    const worker = newWorker({ isWanted: () => watching });
    expect(await worker.runCommentary()).toBe(false);
    watching = true;
    expect(await worker.runCommentary()).toBe(true);
    expect((await feed(matchId)).map((entry) => entry.commentary.source)).toEqual(['ai', 'ai']);
  });

  test('many instances together stay within the requests one key allows', async () => {
    const matchId = await createMatch(server.pool);
    const crowd = Array.from({ length: 12 }, () => newWorker({ requestsPerMinute: 120 }));
    const runAll = async () => {
      const ran: boolean[] = [];
      for (const worker of crowd) ran.push(await worker.runCommentary());
      return ran.filter(Boolean).length;
    };
    await bowl(server.pool, matchId, fixtureOutcomes.slice(0, 3));
    expect(await runAll()).toBe(1);
    await bowl(server.pool, matchId, fixtureOutcomes.slice(3, 6));
    expect(await runAll()).toBe(0);
    // Half a second is this key's share, and the next request covers all that has waited.
    await expect.poll(runAll, { interval: 100 }).toBe(1);
    expect((await jobs(matchId)).every((job) => job.status === 'done')).toBe(true);
  });

  test('when a worker dies mid-job another one finishes it, and there is still one line', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, [ball('legal', 2)]);
    let release = () => {};
    const stuck = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first worker's reply is held back until well after its lease has run out.
    const slowModel: Model = {
      id: 'slow',
      complete: async (request) => {
        await stuck;
        return (model as Model).complete(request);
      },
    };
    const slow = newWorker({ model: slowModel }).runCommentary();
    await vi.waitFor(async () => expect(await jobs(matchId)).toMatchObject([{ status: 'leased' }]));
    expect(await claimJobs(server.pool, 'commentary', 'someone else', 5)).toEqual([]);
    await later();
    await newWorker().runCommentary();
    release();
    await slow;
    const { rows } = await server.pool.query<{ model: string }>(
      'SELECT model FROM commentary WHERE match_id = $1',
      [matchId],
    );
    expect(rows).toEqual([{ model: 'stub-model' }]);
    const events = await server.pool.query('SELECT 1 FROM match_events WHERE match_id = $1', [
      matchId,
    ]);
    expect(events.rowCount).toBe(1);
  });

  test('balls keep coming on time while the provider hangs', async () => {
    const matchId = 'cadence';
    await seedMatch(server.pool, matchId);
    server.provider.answer('commentary', () => 'hang');
    const arrivals: number[] = [];
    const scheduler = new Scheduler({
      pool: server.pool,
      matchId,
      intervalMs: 200,
      onBall: () => arrivals.push(Date.now()),
      log: silent,
    });
    const worker = newWorker();
    worker.start();
    scheduler.start();
    await vi.waitFor(() => expect(arrivals.length).toBeGreaterThan(14), { timeout: 6000 });
    await scheduler.stop();
    const gaps = arrivals.slice(1).map((at, index) => at - (arrivals[index] ?? at));
    expect(Math.max(...gaps)).toBeLessThan(400);

    // The provider comes back, and the lines that were missed are filled in.
    server.provider.answer('commentary');
    await later();
    await vi.waitFor(
      async () =>
        expect((await feed(matchId)).every((entry) => entry.commentary.source === 'ai')).toBe(true),
      { timeout: 8000 },
    );
    await worker.stop();
  });

  test('without a provider nothing is claimed and nothing pretends to be AI', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, [ball('legal', 1)]);
    expect(await newWorker({ model: null }).runCommentary()).toBe(false);
    expect(await jobs(matchId)).toMatchObject([{ status: 'pending', attempts: 0 }]);
  });
});

describe('innings summaries', () => {
  const innings = [
    ball('legal', 6),
    ball('legal', 1),
    ...Array.from({ length: 10 }, () => ball('bowled')),
  ];
  const summary = (matchId: string) =>
    call<{ summary: InningsSummaryEvent }>(
      server.base,
      'GET',
      `/api/matches/${matchId}/innings/1/summary`,
    );

  test('an innings ending produces exactly three highlights with stored figures', async () => {
    const matchId = await createMatch(server.pool);
    const fan = listen(server.base, matchId, 0);
    await bowl(server.pool, matchId, innings.slice(0, -1));
    expect(await newWorker().runSummary()).toBe(false);
    await bowl(server.pool, matchId, innings.slice(-1));
    expect((await summary(matchId)).status).toBe(404);
    expect(await newWorker().runSummary()).toBe(true);

    const { body } = await summary(matchId);
    expect(body.summary).toMatchObject({ innings: 1, throughSeq: 12, source: 'ai' });
    expect(body.summary.headline).toMatch(/ 7\/10 in 2\.0 overs$/);
    expect(body.summary.highlights).toEqual([
      'Arjun top-scored with 7 runs.',
      expect.stringMatching(/^\w+ took \d wickets\.$/),
      'Over 1 was the most productive, with 7 runs.',
    ]);
    await fan.until(() => fan.events.some((event) => event.type === 'innings_summary'));
    expect(await newWorker().runSummary()).toBe(false);
    await fan.close();
  });

  test('a model that keeps failing leaves a factual summary that says it is one', async () => {
    const matchId = await createMatch(server.pool);
    await bowl(server.pool, matchId, innings);
    server.provider.answer('summary', () => ({
      json: { highlights: [{ id: 'TOP_SCORER', line: 'A record 200!' }] },
    }));
    for (let i = 0; i < 3; i += 1) {
      expect((await summary(matchId)).status).toBe(404);
      await newWorker().runSummary();
      await later();
    }
    const { body } = await summary(matchId);
    expect(body.summary.source).toBe('feed');
    expect(body.summary.highlights).toHaveLength(3);
    expect(body.summary.highlights.join(' ')).not.toMatch(/200|record/);
  });
});

test('tidying removes old transport rows and nothing a fan can see', async () => {
  const matchId = await createMatch(server.pool);
  await bowl(server.pool, matchId, [ball('legal', 1), ball('legal', 2)]);
  await newWorker().runCommentary();
  await server.pool.query(`UPDATE match_events SET created_at = now() - interval '2 hours'`);
  await server.pool.query(`UPDATE ai_jobs SET finished_at = now() - interval '2 days'`);
  const before = await feed(matchId);
  await tidyTables(server.pool);
  const left = await server.pool.query(
    `SELECT (SELECT COUNT(*) FROM match_events) + (SELECT COUNT(*) FROM ai_jobs) AS rows`,
  );
  expect(left.rows[0]).toEqual({ rows: 0 });
  expect(await feed(matchId)).toEqual(before);
  // New events continue from the old ids, so connected fans are not affected.
  const fan = listen(server.base, matchId, 2);
  await fan.until(() => fan.events.length > 0);
  await bowl(server.pool, matchId, [ball('legal', 3)]);
  await newWorker().runCommentary();
  await fan.until(() => fan.events.some((event) => event.type === 'commentary'));
  await fan.close();
});
