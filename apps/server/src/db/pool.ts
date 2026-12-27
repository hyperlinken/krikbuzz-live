import { once } from 'node:events';
import pg from 'pg';

const INT8 = 20;

/** Sequences are bigint in the database and plain numbers on the wire. Never round silently. */
export function parseSafeInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new RangeError(`${value} is not a safe integer`);
  return parsed;
}

const types: pg.CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === INT8 && format !== 'binary'
      ? parseSafeInteger
      : pg.types.getTypeParser(oid, format as 'text')) as typeof pg.types.getTypeParser,
};

export type Pool = pg.Pool;
export type Client = pg.PoolClient;
export type Queryable = Pick<pg.Pool, 'query'>;

export interface PoolOptions {
  url: string;
  max: number;
  /** Shown in pg_stat_activity, so a stuck connection can be traced to its owner. */
  name: string;
  /** The address is a transaction pooler. It refuses `options`, so the role holds the limits. */
  pooled?: boolean;
  onError?: (error: Error) => void;
}

/** No request should ever hold a lock or a connection this long. */
const LIMITS = { statement_timeout: 15_000, idle_in_transaction_session_timeout: 15_000 };

/** Gives every later connection of this role the limits, for use with a pooler. */
export async function limitRole(pool: Pool): Promise<void> {
  for (const [setting, ms] of Object.entries(LIMITS)) {
    await pool.query(`ALTER ROLE CURRENT_USER SET ${setting} = ${ms}`);
  }
}

/** How many connections each pool has, so that closing one can wait for the last to go. */
const openConnections = new WeakMap<Pool, number>();
const LONGEST_CLOSE_MS = 3000;

export function createPool({ url, max, name, pooled, onError }: PoolOptions): Pool {
  const options = Object.entries(LIMITS).map(([setting, ms]) => `-c ${setting}=${ms}`);
  const pool = new pg.Pool({
    connectionString: url,
    max,
    application_name: `krikbuzz-${name}`,
    types,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    keepAlive: true,
    ...(pooled ? {} : { options: options.join(' ') }),
  });
  // An idle connection dropping is routine (failover, restart). The next query reconnects.
  pool.on('error', (error) => onError?.(error));
  const count = (change: number) => () =>
    openConnections.set(pool, (openConnections.get(pool) ?? 0) + change);
  pool.on('connect', count(1));
  pool.on('remove', count(-1));
  return pool;
}

/**
 * Closes a pool and waits until its connections are gone. `pool.end()` alone resolves as soon as it
 * has asked them to close, and a host that then freezes the process would leave them open.
 */
export async function closePool(pool: Pool): Promise<void> {
  await pool.end();
  const tooLong = AbortSignal.timeout(LONGEST_CLOSE_MS);
  while ((openConnections.get(pool) ?? 0) > 0 && !tooLong.aborted) {
    await once(pool, 'remove', { signal: tooLong }).catch(() => {});
  }
}

/** Runs `work` on one connection. Commits when it resolves and rolls back when it throws. */
export async function withTransaction<T>(
  pool: Pool,
  work: (client: Client) => Promise<T>,
  begin = 'BEGIN',
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query(begin);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch((failure: Error) => {
      broken = failure;
    });
    throw error;
  } finally {
    // A connection that cannot roll back is in an unknown state, so it is discarded.
    client.release(broken);
  }
}

export const SNAPSHOT_READ = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
