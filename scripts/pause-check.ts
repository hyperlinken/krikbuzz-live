/**
 * On a host that sleeps, does the match really stop, let go of the database and then go on?
 *   vercel env run -e production -- node scripts/pause-check.ts --base https://your-host
 *
 * Close every page of the site first. It looks at the database directly, because any request to
 * the site would wake the match.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { createPool } from '../apps/server/src/db/pool.ts';
import { describeRun, openListener, range, readOptions, round, saveReport } from './lib/probe.ts';

/** Several times the longest pause between two balls. */
const STILL_MS = 15_000;
const GIVE_UP_MS = 180_000;

const options = readOptions({ base: '', match: 'demo', out: '' });
const { base = '', match = '', out = '' } = options;
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!base || !url) throw new Error('This needs --base and a DATABASE_URL');
const run = describeRun(base);
const pool = createPool({ url, max: 1, name: 'pause-check' });

async function look() {
  const { rows } = await pool.query<{ head: number; open: number }>(
    `SELECT last_seq AS head, (
       SELECT COUNT(*)::int FROM pg_stat_activity
       WHERE datname = current_database() AND state LIKE 'idle in transaction%'
     ) AS open FROM matches WHERE id = $1`,
    [match],
  );
  if (!rows[0]) throw new Error('No such match');
  return rows[0];
}

const startedAt = new Date();
let before = await look();
let since = Date.now();
while (Date.now() - since < STILL_MS) {
  if (Date.now() - startedAt.getTime() > GIVE_UP_MS) throw new Error('The match does not stop');
  await sleep(1000);
  const now = await look();
  if (now.head !== before.head) since = Date.now();
  before = now;
}
const stoppedAfterMs = since - startedAt.getTime();

const woken = performance.now();
const fan = openListener(base, match, before.head);
const elapsed = () => round(performance.now() - woken);
await fan.synced;
const connectedMs = elapsed();
while (fan.order.length < 1) await sleep(10);
const firstBallMs = elapsed();
while (fan.order.length < 10) await sleep(50);
fan.stop();
await pool.end();

const expected = range(before.head + 1, before.head + fan.order.length);
const inOrder = expected.every((seq, index) => fan.order[index] === seq);
const passed = inOrder && before.open === 0;
await saveReport(out, {
  verdict: passed ? 'pass' : 'fail',
  ...run,
  startedAt: startedAt.toISOString(),
  stoppedAtBall: before.head,
  secondsUntilItStopped: Math.round(stoppedAfterMs / 1000),
  transactionsLeftOpen: before.open,
  nextVisitor: { connectedMs, firstBallMs, balls: fan.order, sameGameNoGap: inOrder },
});
process.exit(passed ? 0 : 1);
