import type {
  Bucket,
  InningsNumber,
  OwnPredictions,
  Prediction,
  PredictionStatus,
} from '@krikbuzz/contracts';
import type { MatchState } from '@krikbuzz/cricket';
import { openTarget } from '@krikbuzz/cricket';
import type { Pool } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';
import { ApiError } from '../http/errors.ts';
import { UnknownMatchError } from '../match/advance.ts';
import { readOwnRank } from './leaderboard.ts';

export interface PickInput {
  innings: InningsNumber;
  over: number;
  bucket: Bucket;
}

interface PredictionRow {
  cycle_id: number;
  innings: InningsNumber;
  over_no: number;
  bucket: Bucket;
  status: PredictionStatus;
  points: number | null;
  actual_runs: number | null;
  submitted_at: Date;
}

const toPrediction = (row: PredictionRow): Prediction => ({
  cycleId: row.cycle_id,
  innings: row.innings,
  over: row.over_no,
  bucket: row.bucket,
  status: row.status,
  points: row.points,
  actualRuns: row.actual_runs,
  submittedAt: row.submitted_at.toISOString(),
});

function refusal(state: MatchState, pick: PickInput): ApiError {
  const target = openTarget(state);
  const wanted = pick.innings * 100 + pick.over;
  // Within the current game, anything at or before the over in progress has already started.
  const reached = state.innings * 100 + state.over.number;
  const open = `Over ${target.over} of innings ${target.innings} is open now.`;
  return wanted <= reached
    ? new ApiError('OVER_LOCKED', `This over has started. ${open}`)
    : new ApiError('OVER_NOT_OPEN', `That over is not open yet. ${open}`);
}

/**
 * Stores a pick for the one over that is open. It takes the same row lock as the ball writer, so
 * a pick and the first ball of its over always happen one after the other, never at once.
 */
export function submitPick(
  pool: Pool,
  matchId: string,
  userId: string,
  pick: PickInput,
  expectedCycle?: number,
): Promise<Prediction> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ state: MatchState }>(
      'SELECT state FROM matches WHERE id = $1 FOR UPDATE',
      [matchId],
    );
    const state = rows[0]?.state;
    if (!state) throw new UnknownMatchError(matchId);
    const target = openTarget(state);
    if (expectedCycle !== undefined && expectedCycle !== target.cycleId) {
      throw new ApiError('STALE_CYCLE', 'A new game has started. Please pick again.');
    }
    if (pick.innings !== target.innings || pick.over !== target.over) throw refusal(state, pick);

    const inserted = await client.query<PredictionRow>(
      `INSERT INTO predictions (match_id, cycle_id, innings, over_no, user_id, bucket)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING
       RETURNING cycle_id, innings, over_no, bucket, status, points, NULL::int AS actual_runs,
                 submitted_at`,
      [matchId, target.cycleId, target.innings, target.over, userId, pick.bucket],
    );
    const row = inserted.rows[0];
    if (!row) {
      throw new ApiError('DUPLICATE_PICK', `You have already picked over ${target.over}.`);
    }
    return toPrediction(row);
  });
}

/** The fan's picks in this game, the one before it and any already made for the next. */
export async function readOwnPicks(
  pool: Pool,
  matchId: string,
  userId: string,
): Promise<OwnPredictions> {
  const match = await pool.query<{ active_cycle: number }>(
    'SELECT active_cycle FROM matches WHERE id = $1',
    [matchId],
  );
  const cycleId = match.rows[0]?.active_cycle;
  if (cycleId === undefined) throw new UnknownMatchError(matchId);
  const { rows } = await pool.query<PredictionRow>(
    `SELECT p.cycle_id, p.innings, p.over_no, p.bucket, p.status, p.points, p.submitted_at,
            CASE WHEN o.status = 'settled' THEN o.total_runs END AS actual_runs
     FROM predictions p LEFT JOIN overs o USING (match_id, cycle_id, innings, over_no)
     WHERE p.match_id = $1 AND p.user_id = $2 AND p.cycle_id >= $3 - 1
     ORDER BY p.cycle_id DESC, p.innings DESC, p.over_no DESC`,
    [matchId, userId, cycleId],
  );
  return {
    cycleId,
    predictions: rows.map(toPrediction),
    rank: await readOwnRank(pool, matchId, cycleId, userId),
  };
}
