import type { Scorecard } from '@krikbuzz/contracts';
import { ballEvent } from '@krikbuzz/contracts/schemas';
import type { MatchState } from '@krikbuzz/cricket';
import { applyBall, currentInnings, openTarget, startCycle } from '@krikbuzz/cricket';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../apps/server/src/db/migrate.ts';
import { advanceMatch } from '../../apps/server/src/match/advance.ts';
import { readBalls, readCycleBalls, readHead } from '../../apps/server/src/match/balls.ts';
import { Scheduler } from '../../apps/server/src/match/scheduler.ts';
import { seedMatch } from '../../apps/server/src/match/seed.ts';
import type { TestDatabase } from '../helpers/database.ts';
import { bowl, createMatch, createTestDatabase, silent } from '../helpers/database.ts';
import { ball, fixtureOutcomes, vectors } from '../helpers/fixtures.ts';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(() => db?.drop());

const step = (matchId: string, intervalMs = 3_600_000) =>
  advanceMatch(db.pool, matchId, { intervalMs, trigger: 'admin' });
const storedState = async (matchId: string) =>
  (await db.pool.query<{ state: MatchState }>('SELECT state FROM matches WHERE id = $1', [matchId]))
    .rows[0]?.state;

describe('T01 setup', () => {
  it('migrates and seeds twice without creating a second match', async () => {
    expect(await migrate(db.pool)).toEqual([]);
    expect(await seedMatch(db.pool, 'twice')).toBe(true);
    await step('twice');
    expect(await seedMatch(db.pool, 'twice')).toBe(false);
    expect(await readHead(db.pool, 'twice')).toBe(1);
  });
});

describe('T04 stored deliveries', () => {
  it('stores the reference over exactly and reads it back unchanged', async () => {
    const matchId = await createMatch(db.pool);
    const live = await bowl(db.pool, matchId, fixtureOutcomes);
    for (const [index, { expect: want }] of vectors.deliveries.entries()) {
      expect(live[index]).toMatchObject({
        seq: want.seq,
        over: want.over,
        striker: want.strikerBefore,
        score: { runs: want.runs, wickets: want.wickets, overs: want.overs, runRate: want.runRate },
      });
    }
    const replayed = await readBalls(db.pool, matchId, 1, 11);
    expect(replayed.map((entry) => JSON.stringify(entry))).toEqual(
      live.map((entry) => JSON.stringify(entry)),
    );
    for (const entry of replayed) ballEvent.parse(entry);
  });

  it('rebuilds every projection from the rows of two complete games', async () => {
    const matchId = await createMatch(db.pool, { cycleId: 1 });
    let state = startCycle(1);
    while (!(state.cycleId === 2 && state.phase === 'cycle_over')) {
      await step(matchId);
      state = (await storedState(matchId)) ?? state;
    }
    const head = (await readHead(db.pool, matchId)) ?? 0;
    const all = await readBalls(db.pool, matchId, 1, head);
    expect(all.map((entry) => entry.seq)).toEqual(Array.from({ length: head }, (_, i) => i + 1));

    for (const cycleId of [1, 2]) {
      const rows = await readCycleBalls(db.pool, matchId, cycleId);
      const card = rows.reduce<Scorecard | null>((c, next) => applyBall(c, next), null);
      const stored = await db.pool.query(
        `SELECT innings, runs, wickets, legal_balls, target FROM innings
         WHERE match_id = $1 AND cycle_id = $2 ORDER BY innings`,
        [matchId, cycleId],
      );
      expect(
        card?.innings.map(({ innings, runs, wickets, legalBalls, target }) => ({
          innings,
          runs,
          wickets,
          legal_balls: legalBalls,
          target,
        })),
      ).toEqual(stored.rows);
      const overs = await db.pool.query(
        `SELECT innings, over_no AS over, total_runs AS runs, first_seq, last_seq, status FROM overs
         WHERE match_id = $1 AND cycle_id = $2 ORDER BY innings, over_no`,
        [matchId, cycleId],
      );
      expect(
        card?.innings.flatMap((entry) =>
          entry.overs.map((over) => ({
            innings: entry.innings,
            over: over.over,
            runs: over.runs,
            first_seq: over.firstSeq,
            last_seq: over.lastSeq,
            status: over.closed ? 'settled' : 'live',
          })),
        ),
      ).toEqual(overs.rows);
      const last = currentInnings(card);
      expect(last?.closed).toBe(true);
      expect(card?.result?.text).toBeTruthy();
    }
  });

  it('keeps numbers numeric and refuses to rewrite history', async () => {
    const matchId = await createMatch(db.pool);
    const [first] = await bowl(db.pool, matchId, [ball('legal', 1)]);
    expect(typeof first?.seq).toBe('number');
    await expect(
      db.pool.query('UPDATE balls SET bat_runs = 6 WHERE match_id = $1', [matchId]),
    ).rejects.toThrow(/append-only/);
    await expect(db.pool.query('DELETE FROM balls WHERE match_id = $1', [matchId])).rejects.toThrow(
      /append-only/,
    );
  });
});

describe('terminal deliveries in the database', () => {
  it('hands over to the next innings and then the next game on one unbroken sequence', async () => {
    const state: MatchState = {
      ...startCycle(7),
      runs: 0,
      wickets: 9,
      nextBatter: 11,
      strikerId: 'del-10',
      nonStrikerId: 'del-11',
    };
    const matchId = await createMatch(db.pool, { state, lastSeq: 500 });
    const [allOut] = await bowl(db.pool, matchId, [ball('bowled')]);
    expect(allOut).toMatchObject({
      seq: 501,
      phase: 'innings_over',
      overClosed: true,
      next: { strikerId: null, nonStrikerId: 'del-11' },
      openPrediction: { cycleId: 7, innings: 2, over: 1 },
    });
    // Chasing one to win, a wide ends the game without a legal ball being bowled.
    const [won, fresh] = await bowl(db.pool, matchId, [ball('wide'), ball('legal', 2)]);
    expect(won).toMatchObject({
      seq: 502,
      innings: 2,
      target: 1,
      phase: 'cycle_over',
      result: { winner: 'MUM', text: 'Mumbai Tides won by 10 wickets' },
      openPrediction: { cycleId: 8, innings: 1, over: 1 },
    });
    expect(fresh).toMatchObject({ seq: 503, cycleId: 8, innings: 1, over: 1, target: null });
    const cycles = await db.pool.query(
      'SELECT cycle_id, status, start_seq, end_seq FROM cycles WHERE match_id = $1 ORDER BY 1',
      [matchId],
    );
    expect(cycles.rows).toEqual([
      { cycle_id: 7, status: 'complete', start_seq: 501, end_seq: 502 },
      { cycle_id: 8, status: 'live', start_seq: 503, end_seq: null },
    ]);
  });
});

describe('T05 crashes and races', () => {
  it('leaves no trace of a ball that fails before commit', async () => {
    const matchId = await createMatch(db.pool);
    await bowl(db.pool, matchId, fixtureOutcomes.slice(0, 3));
    const before = await storedState(matchId);
    // An impossible outcome throws halfway, after the row lock has been taken.
    await expect(bowl(db.pool, matchId, [ball('bowled')])).rejects.toThrow(/free hit/);
    // A failure on the last write rolls back every earlier one.
    await db.pool.query(
      `CREATE FUNCTION fail_once() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'disk full'; END $$`,
    );
    await db.pool.query(
      `CREATE TRIGGER fail_once BEFORE UPDATE ON matches FOR EACH ROW
         WHEN (NEW.id = '${matchId}') EXECUTE FUNCTION fail_once()`,
    );
    await expect(step(matchId)).rejects.toThrow('disk full');
    await db.pool.query('DROP TRIGGER fail_once ON matches');
    expect(await storedState(matchId)).toEqual(before);
    expect(await readBalls(db.pool, matchId, 4, 99)).toEqual([]);
    const [next] = await bowl(db.pool, matchId, [ball('legal', 0)]);
    expect(next?.seq).toBe(4);
  });

  it('bowls one ball per deadline however many schedulers and admins compete', async () => {
    const matchId = await createMatch(db.pool);
    const seen: number[] = [];
    const schedulers = Array.from(
      { length: 3 },
      () =>
        new Scheduler({
          pool: db.pool,
          matchId,
          intervalMs: 60,
          onBall: (entry) => seen.push(entry.seq),
          log: silent,
        }),
    );
    const started = performance.now();
    for (const scheduler of schedulers) scheduler.start();
    const manual = await Promise.all(Array.from({ length: 5 }, () => step(matchId, 60)));
    await new Promise((resolve) => setTimeout(resolve, 900));
    await Promise.all(schedulers.map((scheduler) => scheduler.stop()));
    const deadlines = Math.ceil((performance.now() - started) / 60);
    for (const result of manual) if (result.status === 'committed') seen.push(result.ball.seq);

    const head = (await readHead(db.pool, matchId)) ?? 0;
    expect(head).toBeGreaterThan(10);
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: head }, (_, i) => i + 1));
    // The first ball, one for each deadline since, and the manual ones. Three schedulers that did
    // not share would write three times as many.
    expect(head).toBeLessThanOrEqual(1 + deadlines + manual.length);
  });

  it('resumes after downtime with one ball and a new deadline, not a burst', async () => {
    const matchId = await createMatch(db.pool);
    await bowl(db.pool, matchId, fixtureOutcomes.slice(0, 5));
    await db.pool.query(
      `UPDATE matches SET next_due_at = now() - interval '1 hour' WHERE id = $1`,
      [matchId],
    );
    const tick = () => advanceMatch(db.pool, matchId, { intervalMs: 2400, trigger: 'timer' });
    const first = await tick();
    expect(first).toMatchObject({ status: 'committed', ball: { seq: 6 } });
    expect(first.waitMs).toBeGreaterThan(2300);
    expect(await tick()).toMatchObject({ status: 'early' });
    expect(openTarget((await storedState(matchId)) ?? startCycle(1))).toMatchObject({ over: 2 });
  });
});
