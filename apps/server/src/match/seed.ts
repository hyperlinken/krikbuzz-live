import { randomFillSync } from 'node:crypto';
import type { MatchState } from '@krikbuzz/cricket';
import { encodeGenerator, seedGenerator, startCycle, TEAMS } from '@krikbuzz/cricket';
import type { Client, Pool, Queryable } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';

/** Creates the row for a game if it is not there yet, freezing the squads it is played with. */
export async function ensureCycle(db: Queryable, matchId: string, cycleId: number): Promise<void> {
  const names = Object.fromEntries(
    TEAMS.flatMap((team) => team.players.map((player) => [player.id, player.name])),
  );
  await db.query(
    `INSERT INTO cycles (match_id, cycle_id, teams, names) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [matchId, cycleId, JSON.stringify(TEAMS), JSON.stringify(names)],
  );
}

export interface SeedOptions {
  cycleId?: number;
  state?: MatchState;
  lastSeq?: number;
}

async function insertMatch(client: Client, matchId: string, options: SeedOptions) {
  const state = options.state ?? startCycle(options.cycleId ?? 1);
  const generator = seedGenerator(randomFillSync(new Uint32Array(4)));
  const inserted = await client.query(
    `INSERT INTO matches (id, state, generator, last_seq) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [matchId, JSON.stringify(state), encodeGenerator(generator), options.lastSeq ?? 0],
  );
  if (inserted.rowCount === 0) return false;
  await client.query('INSERT INTO match_feeds (match_id) VALUES ($1)', [matchId]);
  await ensureCycle(client, matchId, state.cycleId);
  return true;
}

/** Adds the match only if it is missing. Running it again never touches a match in progress. */
export function seedMatch(
  pool: Pool,
  matchId: string,
  options: SeedOptions = {},
): Promise<boolean> {
  return withTransaction(pool, (client) => insertMatch(client, matchId, options));
}
