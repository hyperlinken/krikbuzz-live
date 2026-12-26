import type { LeaderboardRow } from '@krikbuzz/contracts';
import type { Queryable } from '../db/pool.ts';
import { UnknownMatchError } from '../match/advance.ts';

export interface Leaderboard {
  leaderboard: LeaderboardRow[];
  cycleId: number;
  asOfSeq: number;
}

/**
 * Totals come straight from the scored picks, so no separate counter can drift.
 * Order: points, then exact hits, then user id. REST, sockets and "your rank" all use it.
 */
const RANKED = `
  SELECT p.user_id AS "userId", u.name, SUM(p.points)::int AS points,
         COUNT(*) FILTER (WHERE p.points = 10)::int AS "exactHits",
         ROW_NUMBER() OVER (
           ORDER BY SUM(p.points) DESC, COUNT(*) FILTER (WHERE p.points = 10) DESC, p.user_id
         )::int AS rank
  FROM predictions p JOIN users u ON u.id = p.user_id
  WHERE p.match_id = $1 AND p.cycle_id = $2 AND p.status = 'scored'
  GROUP BY p.user_id, u.name`;

export async function readLeaderboard(
  db: Queryable,
  matchId: string,
  options: { cycleId?: number; limit: number },
): Promise<Leaderboard> {
  const match = await db.query<{ active_cycle: number; last_seq: number }>(
    'SELECT active_cycle, last_seq FROM matches WHERE id = $1',
    [matchId],
  );
  const row = match.rows[0];
  if (!row) throw new UnknownMatchError(matchId);
  const cycleId = options.cycleId ?? row.active_cycle;
  const { rows } = await db.query<LeaderboardRow>(
    `SELECT rank, "userId", name, points, "exactHits" FROM (${RANKED}) ranked
     ORDER BY rank LIMIT $3`,
    [matchId, cycleId, options.limit],
  );
  return { leaderboard: rows, cycleId, asOfSeq: row.last_seq };
}

export async function readOwnRank(
  db: Queryable,
  matchId: string,
  cycleId: number,
  userId: string,
): Promise<LeaderboardRow | null> {
  const { rows } = await db.query<LeaderboardRow>(
    `SELECT rank, "userId", name, points, "exactHits" FROM (${RANKED}) ranked
     WHERE "userId" = $3`,
    [matchId, cycleId, userId],
  );
  return rows[0] ?? null;
}
