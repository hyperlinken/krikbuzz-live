import { randomBytes } from 'node:crypto';
import type { BallEvent } from '@krikbuzz/contracts';
import type { MatchState, Outcome } from '@krikbuzz/cricket';
import { startCycle } from '@krikbuzz/cricket';
import pg from 'pg';
import { inject } from 'vitest';
import type { Pool } from '../../apps/server/src/db/pool.ts';
import { createPool } from '../../apps/server/src/db/pool.ts';
import { createLogger } from '../../apps/server/src/log.ts';
import { advanceMatch } from '../../apps/server/src/match/advance.ts';
import { seedMatch } from '../../apps/server/src/match/seed.ts';
import { FIXTURE_CYCLE } from './fixtures.ts';

export const silent = createLogger('silent', 'test');

export interface TestDatabase {
  url: string;
  pool: Pool;
  drop: () => Promise<void>;
}

/** A fresh, fully migrated database that belongs to one test file. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const adminUrl = inject('adminUrl');
  const name = `kb_test_${randomBytes(6).toString('hex')}`;
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: adminUrl });
    await client.connect();
    await client.query(sql).finally(() => client.end());
  };
  await admin(`CREATE DATABASE ${name} TEMPLATE ${inject('templateDatabase')}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createPool({ url: url.href, max: 25, name: 'test' });
  return {
    url: url.href,
    pool,
    drop: async () => {
      await pool.end();
      await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    },
  };
}

let matches = 0;

/** A separate match for one test. The timer never fires, so only the test bowls. */
export async function createMatch(
  pool: Pool,
  options: { state?: MatchState; lastSeq?: number; cycleId?: number } = {},
): Promise<string> {
  matches += 1;
  const id = `match-${process.pid}-${matches}`;
  const state = options.state ?? startCycle(options.cycleId ?? FIXTURE_CYCLE);
  await seedMatch(pool, id, { state, lastSeq: options.lastSeq ?? 0 });
  return id;
}

export async function bowl(pool: Pool, matchId: string, outcomes: Outcome[]): Promise<BallEvent[]> {
  const balls: BallEvent[] = [];
  for (const outcome of outcomes) {
    const result = await advanceMatch(pool, matchId, {
      intervalMs: 3_600_000,
      trigger: 'admin',
      outcome,
    });
    if (result.status !== 'committed') throw new Error('expected a committed ball');
    balls.push(result.ball);
  }
  return balls;
}
