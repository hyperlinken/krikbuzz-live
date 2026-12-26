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
  onError?: (error: Error) => void;
}

export function createPool({ url, max, name, onError }: PoolOptions): Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max,
    application_name: `krikbuzz-${name}`,
    types,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    keepAlive: true,
    // No request should ever hold a lock or a connection this long.
    options: '-c statement_timeout=15000 -c idle_in_transaction_session_timeout=15000',
  });
  // An idle connection dropping is routine (failover, restart). The next query reconnects.
  pool.on('error', (error) => onError?.(error));
  return pool;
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
