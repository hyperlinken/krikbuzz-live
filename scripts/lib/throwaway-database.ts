import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { clusterUrl, startCluster, TEST_CLUSTER } from './local-postgres.ts';

/**
 * Creates an empty database for one run and returns its address. Databases that earlier runs with
 * the same prefix left behind are dropped first. Uses the local test cluster, or TEST_DATABASE_URL.
 */
export async function throwawayDatabase(prefix: string): Promise<string> {
  if (!/^kb_[a-z0-9]+$/.test(prefix)) throw new Error(`Unsafe database prefix ${prefix}`);
  const external = process.env.TEST_DATABASE_URL;
  if (!external) await startCluster(TEST_CLUSTER);
  const adminUrl = external ?? clusterUrl(TEST_CLUSTER, 'postgres');
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const stale = await admin.query<{ datname: string }>(
    'SELECT datname FROM pg_database WHERE starts_with(datname, $1)',
    [`${prefix}_`],
  );
  for (const { datname } of stale.rows) {
    await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
  }
  const name = `${prefix}_${randomBytes(4).toString('hex')}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.href;
}
