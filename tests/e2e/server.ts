import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from '../../apps/server/src/config.ts';
import { createLogger } from '../../apps/server/src/log.ts';
import { startServer } from '../../apps/server/src/server.ts';
import { clusterUrl, startCluster, TEST_CLUSTER } from '../../scripts/lib/local-postgres.ts';
import { startStubProvider } from '../helpers/provider.ts';

/**
 * The real server for browser tests: a fresh database, a match that runs by itself at a faster
 * pace, and the stub AI provider. Nothing here can choose what is bowled.
 */
if (!process.env.TEST_DATABASE_URL) await startCluster(TEST_CLUSTER);
const adminUrl = process.env.TEST_DATABASE_URL ?? clusterUrl(TEST_CLUSTER, 'postgres');
const name = `kb_e2e_${randomBytes(4).toString('hex')}`;

const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
// The test runner kills this process at the end, so the last run's database is still there.
const stale = await admin.query<{ datname: string }>(
  `SELECT datname FROM pg_database WHERE datname LIKE 'kb\\_e2e\\_%'`,
);
for (const { datname } of stale.rows) {
  await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
}
await admin.query(`CREATE DATABASE ${name}`);
await admin.end();

const url = new URL(adminUrl);
url.pathname = `/${name}`;
const provider = await startStubProvider();
const { port } = await startServer(
  loadConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: process.env.E2E_PORT ?? '3100',
    DATABASE_URL: url.href,
    BALL_INTERVAL_MS: '1000',
    AI_PROVIDER: 'custom',
    AI_BASE_URL: provider.url,
    AI_API_KEY: 'test-key',
    AI_MODEL: 'stub-model',
    AI_COMMENTARY_RPM: '600',
  }),
  createLogger('error', 'e2e'),
);
console.log(`Match server for browser tests on port ${port}`);
