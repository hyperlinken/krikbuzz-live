import type { BallEvent } from '@krikbuzz/contracts';
import type { Applied, MatchState, Outcome } from '@krikbuzz/cricket';
import {
  applyDelivery,
  decodeGenerator,
  encodeGenerator,
  nextOutcome,
  openTarget,
  readyForBall,
} from '@krikbuzz/cricket';
import type { Client, Pool } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';
import { settleOver, voidUnstarted } from '../predictions/settle.ts';
import { readBalls } from './balls.ts';
import { ensureCycle } from './seed.ts';

export interface AdvanceOptions {
  intervalMs: number;
  /** `timer` waits for the stored deadline. `admin` bowls now and moves the deadline. */
  trigger: 'timer' | 'admin';
  /** Forces an outcome. Only tests pass this. No route exposes it. */
  outcome?: Outcome;
}

export type AdvanceResult =
  { status: 'early'; waitMs: number } | { status: 'committed'; ball: BallEvent; waitMs: number };

export class UnknownMatchError extends Error {}

/** Lateness up to this keeps the fixed cadence. Anything longer starts a new one from now. */
const KEEP_CADENCE_MS = 500;

interface MatchRow {
  last_seq: number;
  state: MatchState;
  generator: string;
}

async function openRows(client: Client, matchId: string, seq: number, applied: Applied) {
  const { delivery, state } = applied;
  const key = [matchId, delivery.cycleId, delivery.innings];
  if (delivery.over === 1 && delivery.deliveryInOver === 1) {
    if (delivery.innings === 1) {
      await client.query(
        `UPDATE cycles SET status = 'live', start_seq = $3 WHERE match_id = $1 AND cycle_id = $2`,
        [matchId, delivery.cycleId, seq],
      );
    }
    await client.query(
      `INSERT INTO innings
         (match_id, cycle_id, innings, batting_team, bowling_team, target, first_seq)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [...key, state.battingTeam, state.bowlingTeam, state.target, seq],
    );
  }
  // A ball in a settled over would be a bug in the engine, so the conflict must not match it.
  const over = await client.query(
    `INSERT INTO overs AS o
       (match_id, cycle_id, innings, over_no, first_seq, last_seq, legal_balls, total_runs)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $7)
     ON CONFLICT (match_id, cycle_id, innings, over_no) DO UPDATE
       SET last_seq = excluded.last_seq, total_runs = excluded.total_runs,
           legal_balls = o.legal_balls + excluded.legal_balls
       WHERE o.status = 'live'`,
    [...key, delivery.over, seq, delivery.legal ? 1 : 0, state.over.runs],
  );
  if (over.rowCount !== 1) throw new Error(`Over ${delivery.over} is already settled`);
  await client.query(
    `UPDATE innings SET runs = $4, wickets = $5, legal_balls = $6, final_seq = $7
     WHERE match_id = $1 AND cycle_id = $2 AND innings = $3`,
    [...key, state.runs, state.wickets, state.legalBalls, applied.endedInnings ? seq : null],
  );
}

async function closeRows(client: Client, matchId: string, seq: number, applied: Applied) {
  const { delivery, state, closedOver, endedInnings } = applied;
  const key = { matchId, cycleId: delivery.cycleId, innings: delivery.innings };
  if (closedOver) await settleOver(client, { ...key, over: closedOver.over }, closedOver.runs);
  if (endedInnings) {
    await voidUnstarted(client, { ...key, over: delivery.over });
    await client.query(
      `INSERT INTO ai_jobs (kind, match_id, subject_key, seq) VALUES ('summary', $1, $2, $3)`,
      [matchId, `${delivery.cycleId}:${delivery.innings}`, seq],
    );
  }
  if (state.phase === 'cycle_over') {
    await client.query(
      `UPDATE cycles SET status = 'complete', end_seq = $3, result = $4
       WHERE match_id = $1 AND cycle_id = $2`,
      [matchId, delivery.cycleId, seq, JSON.stringify(state.result)],
    );
  }
}

async function insertBall(client: Client, matchId: string, seq: number, applied: Applied) {
  const { delivery, state } = applied;
  await client.query(
    `INSERT INTO balls
       (match_id, seq, cycle_id, innings, over_no, delivery_in_over, striker_id, non_striker_id,
        bowler_id, kind, bat_runs, extra_runs, legal, wicket, free_hit, runs_after, wickets_after,
        legal_after, over_runs, over_closed, next_striker_id, next_non_striker_id, next_free_hit,
        phase)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
             $19, $20, $21, $22, $23, $24)`,
    [
      matchId,
      seq,
      delivery.cycleId,
      delivery.innings,
      delivery.over,
      delivery.deliveryInOver,
      delivery.strikerId,
      delivery.nonStrikerId,
      delivery.bowlerId,
      delivery.kind,
      delivery.batRuns,
      delivery.extras,
      delivery.legal,
      delivery.wicket,
      delivery.freeHit,
      state.runs,
      state.wickets,
      state.legalBalls,
      state.over.runs,
      applied.closedOver !== null,
      state.strikerId,
      state.nonStrikerId,
      state.freeHit,
      state.phase,
    ],
  );
}

/**
 * Bowls exactly one ball, or none if the timer fired early. The match row lock makes this safe
 * to call from any number of schedulers and admins at once: whoever waited re-reads the deadline
 * after getting the lock and finds that the ball has already been bowled.
 */
export function advanceMatch(
  pool: Pool,
  matchId: string,
  options: AdvanceOptions,
): Promise<AdvanceResult> {
  return withTransaction(pool, async (client): Promise<AdvanceResult> => {
    const locked = await client.query<MatchRow>(
      'SELECT last_seq, state, generator FROM matches WHERE id = $1 FOR UPDATE',
      [matchId],
    );
    const match = locked.rows[0];
    if (!match) throw new UnknownMatchError(matchId);

    if (options.trigger === 'timer') {
      // The clock is read after the lock, because waiting for it can take longer than an interval.
      const due = await client.query<{ wait_ms: number }>(
        `SELECT (EXTRACT(EPOCH FROM next_due_at - clock_timestamp()) * 1000)::float8 AS wait_ms
         FROM matches WHERE id = $1`,
        [matchId],
      );
      const waitMs = due.rows[0]?.wait_ms ?? 0;
      if (waitMs > 0) return { status: 'early', waitMs };
    }

    const before = readyForBall(match.state);
    const drawn = nextOutcome(decodeGenerator(match.generator), before.freeHit);
    const applied = applyDelivery(before, options.outcome ?? drawn.outcome);
    const seq = match.last_seq + 1;

    await openRows(client, matchId, seq, applied);
    await closeRows(client, matchId, seq, applied);
    const target = openTarget(applied.state);
    if (target.cycleId !== applied.state.cycleId) {
      await ensureCycle(client, matchId, target.cycleId);
    }
    await client.query(
      `INSERT INTO ai_jobs (kind, match_id, subject_key, seq) VALUES ('commentary', $1, $2, $3)`,
      [matchId, String(seq), seq],
    );
    await insertBall(client, matchId, seq, applied);

    const moved = await client.query<{ wait_ms: number }>(
      `UPDATE matches
       SET last_seq = $2, state = $3, generator = $4,
           next_due_at = $5 * interval '1 millisecond' + CASE
             WHEN $6 AND clock_timestamp() - next_due_at < $7 * interval '1 millisecond'
             THEN next_due_at ELSE clock_timestamp() END
       WHERE id = $1
       RETURNING (EXTRACT(EPOCH FROM next_due_at - clock_timestamp()) * 1000)::float8 AS wait_ms`,
      [
        matchId,
        seq,
        JSON.stringify(applied.state),
        encodeGenerator(drawn.state),
        options.intervalMs,
        options.trigger === 'timer',
        KEEP_CADENCE_MS,
      ],
    );
    // Reading the ball back through the replay query is what makes live and replay identical.
    const [ball] = await readBalls(client, matchId, seq, seq);
    if (!ball) throw new Error(`Ball ${seq} was not stored`);
    return { status: 'committed', ball, waitMs: Math.max(0, moved.rows[0]?.wait_ms ?? 0) };
  });
}
