import type { ChatEvent, CommentaryEvent, InningsSummaryEvent } from '@krikbuzz/contracts';
import type { Client } from '../db/pool.ts';

type RoomEventPayload = ChatEvent | CommentaryEvent | InningsSummaryEvent;

/**
 * Reserves `count` room event ids and returns the first. The row lock is held until commit, so
 * ids become visible in order. Call it as late in the transaction as possible.
 */
export async function reserveEventIds(client: Client, matchId: string, count = 1): Promise<number> {
  const { rows } = await client.query<{ last_event_id: number }>(
    `UPDATE match_feeds SET last_event_id = last_event_id + $2
     WHERE match_id = $1 RETURNING last_event_id`,
    [matchId, count],
  );
  const last = rows[0]?.last_event_id;
  if (last === undefined) throw new Error(`No feed for match ${matchId}`);
  return last - count + 1;
}

/** Appends events for every replica to broadcast. They become visible when the caller commits. */
export async function appendEvents(
  client: Client,
  matchId: string,
  firstId: number,
  events: RoomEventPayload[],
): Promise<void> {
  if (events.length === 0) return;
  await client.query(
    `INSERT INTO match_events (match_id, id, payload)
     SELECT $1, $2 + position - 1, payload
     FROM json_array_elements($3::json) WITH ORDINALITY AS item (payload, position)`,
    [matchId, firstId, JSON.stringify(events)],
  );
}
