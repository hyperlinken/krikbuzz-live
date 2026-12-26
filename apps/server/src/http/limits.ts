import { createHash } from 'node:crypto';
import type { Queryable } from '../db/pool.ts';
import { ApiError } from './errors.ts';

export interface Limit {
  /** Names the action. The caller is hashed, so no address or email is stored. */
  action: string;
  max: number;
  windowSeconds: number;
  message: string;
}

/** Counts one hit in a fixed window shared by every replica, and refuses once it is full. */
export async function enforceLimit(db: Queryable, limit: Limit, caller: string): Promise<void> {
  const digest = createHash('sha256').update(caller).digest('base64url').slice(0, 22);
  const { rows } = await db.query<{ hits: number; retry_after: number }>(
    `INSERT INTO rate_counters (bucket, window_start)
     VALUES ($1, to_timestamp(floor(extract(epoch FROM clock_timestamp()) / $2) * $2))
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_counters.hits + 1
     RETURNING hits,
       ceil(extract(epoch FROM window_start) + $2 - extract(epoch FROM clock_timestamp()))::int
         AS retry_after`,
    [`${limit.action}:${digest}`, limit.windowSeconds],
  );
  const row = rows[0];
  if (row && row.hits > limit.max) {
    throw new ApiError('RATE_LIMITED', limit.message, Math.max(1, row.retry_after));
  }
}
