import type { Client, Queryable } from '../db/pool.ts';

export interface Job {
  id: number;
  matchId: string;
  subject: string;
  seq: number;
  attempts: number;
}

export type JobKind = 'commentary' | 'summary';

/** Long enough for one provider call and its save. A crashed worker's jobs return after this. */
const LEASE_SECONDS = 45;
export const MAX_ATTEMPTS = 6;
/** The freshest jobs are claimed first, so the last claim is always among the newest rows. */
const RECENT = 100;
/** A line this late helps nobody. The ball keeps its factual description. */
const EXPIRES_AFTER = "interval '1 hour'";

/**
 * Leases due jobs, freshest ball first. This is one auto-committed statement, so no transaction
 * is open while the model is called, and SKIP LOCKED keeps two workers off the same job.
 *
 * Nothing is claimed within `gapMs` of the last claim by any worker. The provider counts requests
 * for the whole key, however many instances share it. Two claims in the same instant can both
 * pass, which a quota with a little room survives.
 */
export async function claimJobs(
  db: Queryable,
  kind: JobKind,
  owner: string,
  limit: number,
  gapMs = 0,
): Promise<Job[]> {
  const { rows } = await db.query<Job>(
    `UPDATE ai_jobs j
     SET status = 'leased', lease_owner = $2, attempts = attempts + 1,
         lease_until = now() + ${LEASE_SECONDS} * interval '1 second'
     FROM (
       SELECT id FROM ai_jobs
       WHERE kind = $1 AND status IN ('pending', 'leased') AND next_try_at <= now()
         AND (status = 'pending' OR lease_until < now())
         AND NOT EXISTS (
           SELECT 1 FROM (SELECT kind, lease_until FROM ai_jobs ORDER BY id DESC LIMIT ${RECENT}) r
           WHERE r.kind = $1 AND r.lease_until > now() + ${LEASE_SECONDS} * interval '1 second'
             - $4::float8 * interval '1 millisecond'
         )
       ORDER BY seq DESC LIMIT $3 FOR UPDATE SKIP LOCKED
     ) due
     WHERE j.id = due.id
     RETURNING j.id, j.match_id AS "matchId", j.subject_key AS subject, j.seq, j.attempts`,
    [kind, owner, limit, gapMs],
  );
  return rows.sort((a, b) => a.seq - b.seq);
}

/** Marks jobs done and returns the ids this worker still owned. A late worker gets none. */
export async function finishJobs(
  client: Client,
  ids: number[],
  owner: string,
): Promise<Set<number>> {
  const { rows } = await client.query<{ id: number }>(
    `UPDATE ai_jobs SET status = 'done', finished_at = now(), lease_owner = NULL, last_error = NULL
     WHERE id = ANY($1) AND lease_owner = $2 AND status = 'leased' RETURNING id`,
    [ids, owner],
  );
  return new Set(rows.map((row) => row.id));
}

/** Puts jobs back with a growing, jittered delay, or gives up once they are too old. */
export async function retryJobs(
  db: Queryable,
  ids: number[],
  owner: string,
  reason: string,
  options: { delayMs?: number; countAttempt?: boolean } = {},
): Promise<void> {
  if (ids.length === 0) return;
  const { delayMs, countAttempt = true } = options;
  await db.query(
    `UPDATE ai_jobs
     SET attempts = attempts - CASE WHEN $4 THEN 0 ELSE 1 END, lease_owner = NULL, last_error = $3,
         status = CASE WHEN $4 AND attempts >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
         finished_at = CASE WHEN $4 AND attempts >= ${MAX_ATTEMPTS} THEN now() END,
         next_try_at = now() + COALESCE($5::float8, 2000 * 2 ^ attempts * (0.75 + random() / 2))
           * interval '1 millisecond'
     WHERE id = ANY($1) AND lease_owner = $2 AND status = 'leased'`,
    [ids, owner, reason, countAttempt, delayMs ?? null],
  );
}

/** Removes rows whose only purpose has passed. Balls, chat, picks and results are never touched. */
export async function tidyTables(db: Queryable): Promise<void> {
  await db.query(
    `UPDATE ai_jobs SET status = 'failed', finished_at = now(), last_error = 'expired'
     WHERE status = 'pending' AND created_at < now() - ${EXPIRES_AFTER}`,
  );
  await db.query(
    `DELETE FROM ai_jobs WHERE status IN ('done', 'failed') AND finished_at < now() - interval '1 day'`,
  );
  await db.query(`DELETE FROM match_events WHERE created_at < now() - interval '1 hour'`);
  await db.query(`DELETE FROM chat_attempts WHERE attempted_at < now() - interval '1 minute'`);
  await db.query(`DELETE FROM rate_counters WHERE window_start < now() - interval '1 hour'`);
  await db.query(`DELETE FROM sessions WHERE expires_at < now() - interval '1 day'`);
}

export interface JobCounts {
  kind: JobKind;
  status: string;
  jobs: number;
  oldestSeconds: number;
}

export async function countJobs(db: Queryable): Promise<JobCounts[]> {
  const { rows } = await db.query<JobCounts>(
    `SELECT kind, status, COUNT(*)::int AS jobs,
            EXTRACT(EPOCH FROM now() - MIN(created_at))::int AS "oldestSeconds"
     FROM ai_jobs GROUP BY kind, status ORDER BY kind, status`,
  );
  return rows;
}
