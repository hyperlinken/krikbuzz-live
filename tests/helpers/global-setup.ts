import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrate } from '../../apps/server/src/db/migrate.ts';
import { createPool } from '../../apps/server/src/db/pool.ts';
import {
  clusterUrl,
  startCluster,
  stopCluster,
  TEST_CLUSTER,
} from '../../scripts/lib/local-postgres.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    templateDatabase: string;
  }
}

const TEMPLATE = 'kb_test_template';

/** Migrates one template database. Every test file then clones it, which takes milliseconds. */
export default async function setup(project: TestProject) {
  const external = process.env.TEST_DATABASE_URL;
  const started = external ? false : await startCluster(TEST_CLUSTER);
  const adminUrl = external ?? clusterUrl(TEST_CLUSTER, 'postgres');

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const stale = await admin.query<{ datname: string }>(
    `SELECT datname FROM pg_database WHERE datname LIKE 'kb\\_test\\_%'`,
  );
  for (const { datname } of stale.rows) {
    await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
  }
  await admin.query(`CREATE DATABASE ${TEMPLATE}`);
  await admin.end();

  const templateUrl = new URL(adminUrl);
  templateUrl.pathname = `/${TEMPLATE}`;
  const pool = createPool({ url: templateUrl.href, max: 1, name: 'template' });
  await migrate(pool);
  await pool.end();

  project.provide('adminUrl', adminUrl);
  project.provide('templateDatabase', TEMPLATE);
  return async () => {
    if (started) await stopCluster(TEST_CLUSTER);
  };
}
