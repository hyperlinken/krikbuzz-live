/**
 * Does a fan who loses the connection get every missed ball, in order, before live ones?
 *   pnpm test:replay --base https://your-host --clients 10 --away 12
 *
 * Kept apart from the live probe, because catching up on old balls is a different measurement.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import {
  describeRun,
  now,
  openListener,
  range,
  readBalls,
  readHead,
  readOptions,
  round,
  saveReport,
} from './lib/probe.ts';

const options = readOptions({
  base: 'http://localhost:3000',
  match: 'demo',
  clients: '10',
  /** Seconds spent offline. */
  away: '12',
  out: '',
});
const { base = '', match = '', out = '' } = options;
const PATIENCE_MS = 20_000;
const run = describeRun(base);

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + PATIENCE_MS;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Gave up waiting for ${what}`);
    await sleep(10);
  }
}

/** One fan: watch, drop, stay away, come back, and carry on until a new live ball arrives. */
async function dropAndReturn(index: number, head: number) {
  const first = openListener(base, match, head);
  await first.synced;
  // Each fan leaves at a different ball, half of them without closing the socket properly.
  const leaveAfter = head + 1 + (index % 4);
  await until(() => first.arrivals.has(leaveAfter), `ball ${leaveAfter}`);
  const applied = Math.max(...first.arrivals.keys());
  first.stop(index % 2 === 0);
  await sleep(Number(options.away) * 1000);

  const missedUpTo = await readHead(base, match);
  const reconnecting = now();
  const second = openListener(base, match, applied);
  await until(() => second.arrivals.has(missedUpTo), `replay to ${missedUpTo}`);
  const catchUpMs = (second.arrivals.get(missedUpTo) ?? now()) - reconnecting;
  await until(() => second.arrivals.has(missedUpTo + 1), 'the next live ball');
  second.stop();

  const received = [...first.order, ...second.order];
  const last = received.at(-1) ?? 0;
  const stored = (await readBalls(base, match, head)).filter((ball) => ball.seq <= last);
  return {
    fan: index + 1,
    leftAfter: applied,
    missed: missedUpTo - applied,
    replayed: second.order.filter((seq) => seq <= missedUpTo),
    firstLive: missedUpTo + 1,
    catchUpMs: round(catchUpMs),
    complete:
      String(received) === String(range(head + 1, last)) &&
      String(received) === String(stored.map((ball) => ball.seq)),
  };
}

const startedAt = new Date();
const head = await readHead(base, match);
const fans = await Promise.all(
  range(0, Number(options.clients) - 1).map((index) => dropAndReturn(index, head)),
);
const verdict = fans.every((fan) => fan.complete && fan.missed > 0) ? 'pass' : 'fail';
const report = {
  test: 'a returning fan gets every missed ball, in order, before live ones',
  verdict,
  ...run,
  startedAt: startedAt.toISOString(),
  finishedAt: new Date().toISOString(),
  match,
  secondsAway: Number(options.away),
  slowestCatchUpMs: Math.max(...fans.map((fan) => fan.catchUpMs)),
  fans,
};
console.log(JSON.stringify(report, null, 2));
if (out) saveReport(out, report);
process.exit(verdict === 'pass' ? 0 : 1);
