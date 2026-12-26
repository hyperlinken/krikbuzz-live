import { waitUntil } from '@vercel/functions';
import { loadConfig } from './config.ts';
import { createLogger } from './log.ts';
import { createOnDemandServer } from './on-demand-server.ts';

/**
 * The same app as main.ts, for Vercel. It runs code only while a request or a socket is open, and
 * cuts each of them after 300 seconds. Fans are asked to reconnect a little earlier than that,
 * which the page does without a visible break, and which leaves time to close the database.
 *
 * A crowd is spread over dozens of instances, far more than PostgreSQL has connections for, so
 * they share a pooler. scripts/build-vercel.ts runs the migrations, which cannot go through one.
 */
const config = loadConfig({
  NODE_ENV: 'production',
  TRUST_PROXY: '1',
  WS_MAX_AGE_SECONDS: '270',
  IDLE_PAUSE_MINUTES: '30',
  DATABASE_POOLED: 'true',
  RUN_MIGRATIONS: 'false',
  AI_COMMENTARY_ALWAYS: 'false',
  ...process.env,
  // What `require` already means in this version of pg, said in a way that logs no warning.
  DATABASE_URL: process.env.DATABASE_URL?.replace('sslmode=require', 'sslmode=verify-full'),
});
const { server, close } = createOnDemandServer({
  config,
  log: createLogger(config.LOG_LEVEL, 'vercel'),
  stayAwake: waitUntil,
  visitMs: 60_000,
  lingerMs: 3000,
});
process.once('SIGTERM', () => void close());

export default server;
