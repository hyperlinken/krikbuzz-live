import type { ChatMessage, PublicUser } from '@krikbuzz/contracts';
import { CHAT_LIMIT } from '@krikbuzz/contracts';
import { ModelError } from '../ai/model.ts';
import type { Client, Pool, Queryable } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';
import { ApiError } from '../http/errors.ts';
import { UnknownMatchError } from '../match/advance.ts';
import { appendEvents, reserveEventIds } from '../realtime/events.ts';
import type { Moderator } from './moderation.ts';

const HISTORY = 50;

interface MessageRow {
  id: number;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

const toMessage = (row: MessageRow): ChatMessage => ({
  id: row.id,
  userId: row.user_id,
  name: row.name,
  text: row.text,
  createdAt: row.created_at.toISOString(),
});

/**
 * Admits at most five attempts per fan in any ten seconds, across all replicas.
 * The clock is read after the fan's row is locked, so two replicas cannot both see room for a
 * fifth message. A refused attempt leaves no trace and never pushes the wait further out.
 * Returns the wait in milliseconds, or 0 when the attempt was admitted. `at` is for tests.
 */
export async function admitAttempt(client: Client, userId: string, at?: Date): Promise<number> {
  // NO KEY UPDATE still lets other tables insert rows that reference this user.
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  const { rows } = await client.query<{ now: Date; used: number; wait_ms: number | null }>(
    `WITH clock AS (SELECT COALESCE($2::timestamptz, clock_timestamp()) AS now)
     SELECT clock.now, COUNT(a.id)::int AS used,
            (EXTRACT(EPOCH FROM MIN(a.attempted_at) + $3 * interval '1 millisecond' - clock.now)
              * 1000)::float8 AS wait_ms
     FROM clock LEFT JOIN chat_attempts a
       ON a.user_id = $1 AND a.attempted_at > clock.now - $3 * interval '1 millisecond'
     GROUP BY clock.now`,
    [userId, at ?? null, CHAT_LIMIT.windowMs],
  );
  const row = rows[0];
  if (row && row.used >= CHAT_LIMIT.attempts) return Math.max(1, row.wait_ms ?? 1);
  await client.query(
    'INSERT INTO chat_attempts (user_id, attempted_at) VALUES ($1, COALESCE($2, clock_timestamp()))',
    [userId, at ?? null],
  );
  return 0;
}

/** Checks the limit, then the content, and only then stores and announces the message. */
export async function postMessage(
  deps: { pool: Pool; moderator: Moderator },
  matchId: string,
  user: PublicUser,
  text: string,
): Promise<ChatMessage> {
  const { pool, moderator } = deps;
  const match = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
  if (match.rowCount === 0) throw new UnknownMatchError(matchId);

  const waitMs = await withTransaction(pool, (client) => admitAttempt(client, user.id));
  if (waitMs > 0) {
    throw new ApiError(
      'RATE_LIMITED',
      'You can send 5 messages every 10 seconds.',
      Math.ceil(waitMs / 1000),
    );
  }

  // No lock or connection is held while the model thinks.
  const verdict = await moderator.judge(text).catch((error: unknown) => {
    if (!(error instanceof ModelError)) throw error;
    throw new ApiError(
      'MODERATION_UNAVAILABLE',
      'Messages cannot be checked right now, so yours was not posted. Try again shortly.',
      5,
    );
  });
  if (!verdict.allowed) {
    throw new ApiError('MESSAGE_BLOCKED', 'That message was not posted. Keep it friendly.');
  }

  return withTransaction(pool, async (client) => {
    const id = await reserveEventIds(client, matchId);
    const { rows } = await client.query<{ created_at: Date }>(
      `INSERT INTO chat_messages (match_id, id, cycle_id, user_id, text)
       SELECT id, $2, active_cycle, $3, $4 FROM matches WHERE id = $1 RETURNING created_at`,
      [matchId, id, user.id, text],
    );
    const message: ChatMessage = {
      id,
      userId: user.id,
      name: user.name,
      text,
      createdAt: (rows[0]?.created_at ?? new Date()).toISOString(),
    };
    await appendEvents(client, matchId, id, [{ type: 'chat', matchId, message }]);
    return message;
  });
}

/** The latest messages, or everything after an id the client already has. Oldest first. */
export async function readMessages(
  db: Queryable,
  matchId: string,
  after?: number,
): Promise<ChatMessage[]> {
  const { rows } = await db.query<MessageRow>(
    `SELECT * FROM (
       SELECT m.id, m.user_id, u.name, m.text, m.created_at
       FROM chat_messages m JOIN users u ON u.id = m.user_id
       WHERE m.match_id = $1 AND m.id > $2
       ORDER BY CASE WHEN $3 THEN m.id END ASC, m.id DESC LIMIT $4
     ) page ORDER BY id`,
    [matchId, after ?? 0, after !== undefined, HISTORY],
  );
  return rows.map(toMessage);
}
