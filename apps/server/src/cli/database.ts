import { loadEnvFile } from '../config.ts';
import type { Pool } from '../db/pool.ts';
import { createPool } from '../db/pool.ts';

/** Runs one command against DATABASE_URL and closes the connection afterwards. */
export async function withDatabase(work: (pool: Pool) => Promise<void>): Promise<void> {
  loadEnvFile();
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Copy .env.example to .env, or export it.');
    process.exit(1);
  }
  const pool = createPool({ url, max: 2, name: 'cli' });
  try {
    await work(pool);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
