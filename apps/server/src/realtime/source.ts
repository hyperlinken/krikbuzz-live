import type { BallEvent, LeaderboardEvent } from '@krikbuzz/contracts';
import type { Pool } from '../db/pool.ts';
import { readBalls } from '../match/balls.ts';
import { readLeaderboard } from '../predictions/leaderboard.ts';
import type { BallFrame, RoomSource } from './room.ts';

export const toFrame = (ball: BallEvent): BallFrame => ({
  seq: ball.seq,
  overClosed: ball.overClosed,
  data: Buffer.from(JSON.stringify(ball)),
});

const BROADCAST_ROWS = 50;

export class UnknownRoomError extends Error {}

/** Reads a room's balls, events and ranks from PostgreSQL. */
export function databaseSource(pool: Pool, matchId: string): RoomSource {
  return {
    async head() {
      const { rows } = await pool.query<{ seq: number; event_id: number }>(
        `SELECT m.last_seq AS seq, f.last_event_id AS event_id
         FROM matches m JOIN match_feeds f ON f.match_id = m.id WHERE m.id = $1`,
        [matchId],
      );
      const row = rows[0];
      if (!row) throw new UnknownRoomError(matchId);
      return { seq: row.seq, eventId: row.event_id };
    },
    async balls(from, to) {
      if (to < from) return [];
      return (await readBalls(pool, matchId, from, to)).map(toFrame);
    },
    async events(afterId) {
      const { rows } = await pool.query<{ id: number; json: string }>(
        `SELECT id, payload::text AS json FROM match_events
         WHERE match_id = $1 AND id > $2 ORDER BY id LIMIT 500`,
        [matchId, afterId],
      );
      return rows;
    },
    async leaderboard() {
      const { cycleId, asOfSeq, leaderboard } = await readLeaderboard(pool, matchId, {
        limit: BROADCAST_ROWS,
      });
      const event: LeaderboardEvent = {
        type: 'leaderboard',
        matchId,
        cycleId,
        asOfSeq,
        rows: leaderboard,
      };
      return JSON.stringify(event);
    },
  };
}
