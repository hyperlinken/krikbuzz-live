import type { InningsNumber } from '@krikbuzz/contracts';
import { BUCKETS } from '@krikbuzz/contracts';
import { bucketFor, pointsFor } from '@krikbuzz/cricket';
import type { Queryable } from '../db/pool.ts';

export interface OverKey {
  matchId: string;
  cycleId: number;
  innings: InningsNumber;
  over: number;
}

/**
 * Scores every pending pick for a finished over. Runs inside the closing ball's transaction.
 * Both updates check the current status, so a repeat changes nothing and awards nothing.
 */
export async function settleOver(db: Queryable, key: OverKey, runs: number): Promise<number> {
  const actual = bucketFor(runs);
  const closed = await db.query(
    `UPDATE overs SET status = 'settled', actual_bucket = $5, settled_at = now()
     WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_no = $4 AND status = 'live'`,
    [key.matchId, key.cycleId, key.innings, key.over, actual],
  );
  if (closed.rowCount === 0) return 0;
  const [low, middle, high] = BUCKETS.map((bucket) => pointsFor(bucket, actual));
  const scored = await db.query(
    `UPDATE predictions
     SET status = 'scored', settled_at = now(),
         points = CASE bucket WHEN '0-5' THEN $5::int WHEN '6-10' THEN $6::int ELSE $7::int END
     WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_no = $4
       AND status = 'pending'`,
    [key.matchId, key.cycleId, key.innings, key.over, low, middle, high],
  );
  return scored.rowCount ?? 0;
}

/** An innings can end early. Picks for overs that will now never start are voided, not scored. */
export async function voidUnstarted(db: Queryable, last: OverKey): Promise<number> {
  const voided = await db.query(
    `UPDATE predictions SET status = 'void', settled_at = now()
     WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_no > $4
       AND status = 'pending'`,
    [last.matchId, last.cycleId, last.innings, last.over],
  );
  return voided.rowCount ?? 0;
}
