/**
 * Everything needed to work on the app: a database, the server with reload, and the web client.
 * Uses DATABASE_URL from .env or the environment, or else a private PostgreSQL in .local/.
 */
import { spawn, spawnSync } from 'node:child_process';
import { loadEnvFile } from '../apps/server/src/config.ts';
import { clusterUrl, DEV_CLUSTER } from './lib/local-postgres.ts';

loadEnvFile();
const env = { ...process.env };
if (!env.DATABASE_URL) {
  const up = spawnSync(process.execPath, ['scripts/local-db.ts', 'up'], { stdio: 'inherit' });
  if (up.status !== 0) process.exit(1);
  env.DATABASE_URL = clusterUrl(DEV_CLUSTER, 'krikbuzz');
}

const children = [
  spawn(process.execPath, ['--watch', 'apps/server/src/main.ts'], { env, stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], {
    cwd: 'apps/web',
    env,
    stdio: 'inherit',
  }),
];
const stop = () => {
  for (const child of children) child.kill();
};
for (const child of children) child.on('exit', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
