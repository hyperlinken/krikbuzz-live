/**
 * Does every ball reach every fan within a second?
 *   pnpm test:live --base https://your-host --clients 50 --balls 100
 *
 * Delay is measured from the timestamp the database gives a ball just before it is committed to
 * its arrival on each socket, after correcting for the difference between the two clocks.
 *
 * With an admin's token in ADMIN_TOKEN, the report also says how the server coped: memory, event
 * loop delay, database waits and the longest time between balls.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { Listener } from './lib/probe.ts';
import {
  calibrateClock,
  describeRun,
  openListener,
  percentile,
  range,
  readBalls,
  readHead,
  readOptions,
  round,
  saveReport,
  saveText,
  watchServer,
} from './lib/probe.ts';

const LIMIT_MS = 1000;
const SLOWEST_BALL_MS = 3000;

const options = readOptions({
  base: 'http://localhost:3000',
  match: 'demo',
  clients: '50',
  balls: '100',
  out: '',
  /** A file for every single receipt, as CSV. */
  raw: '',
});
const { base = '', match = '', out = '', raw = '' } = options;
const run = describeRun(base);
const clientCount = Number(options.clients);
const ballCount = Number(options.balls);

const clock = await calibrateClock(base);
const server = watchServer(base, process.env.ADMIN_TOKEN);
const startedAt = new Date();
const head = await readHead(base, match);
const clients = range(1, clientCount).map(() => openListener(base, match, head));
await Promise.all(clients.map((client) => client.synced));
console.log(`${clientCount} sockets are connected and caught up.`);

// The measured range starts only after every fan is ready, and nothing in it is ever left out.
const from = (await readHead(base, match)) + 2;
const to = from + ballCount - 1;
console.log(`Measuring balls ${from} to ${to}, about ${Math.round((ballCount * 2.4) / 60)} min.`);
const deadline = Date.now() + (ballCount + 2) * SLOWEST_BALL_MS + 15_000;
const finished = (client: Listener) => client.arrivals.has(to) || client.closedEarly;
while (!clients.every(finished) && Date.now() < deadline) await sleep(250);
// Leave time for a late repeat, which would be a fault.
await sleep(1000);
const serverHealth = await server.finish();
for (const client of clients) client.stop();
const finishedAt = new Date();

const stored = (await readBalls(base, match, from - 1)).filter((ball) => ball.seq <= to);
const expected = range(from, to);
const inRange = (seq: number) => seq >= from && seq <= to;
const delays: Array<{ client: number; seq: number; ms: number }> = [];
const missing: Array<{ client: number; seq: number }> = [];
let duplicates = 0;
let outOfOrder = 0;
clients.forEach((client, index) => {
  const order = client.order.filter(inRange);
  duplicates += order.length - new Set(order).size;
  outOfOrder += order.filter((seq, i) => i > 0 && seq <= (order[i - 1] ?? 0)).length;
  for (const seq of expected) {
    const arrived = client.arrivals.get(seq);
    const ball = stored.find((entry) => entry.seq === seq);
    if (arrived === undefined || !ball) missing.push({ client: index + 1, seq });
    else {
      const ms = arrived + clock.offsetMs - Date.parse(ball.occurredAt);
      delays.push({ client: index + 1, seq, ms });
    }
  }
});

const sorted = delays.map((entry) => entry.ms).sort((a, b) => a - b);
const worst = delays.reduce(
  (a, b) => (b.ms > a.ms ? b : a),
  delays[0] ?? { client: 0, seq: 0, ms: 0 },
);
const late = delays.filter((entry) => entry.ms >= LIMIT_MS).length;
const gaps = stored
  .slice(1)
  .map((ball, i) => Date.parse(ball.occurredAt) - Date.parse(stored[i]?.occurredAt ?? ''));
const disconnected = clients.filter((client) => client.closedEarly).length;
const complete =
  missing.length === 0 &&
  duplicates === 0 &&
  outOfOrder === 0 &&
  disconnected === 0 &&
  stored.length === ballCount;
const verdict =
  !complete || late > 0
    ? 'fail'
    : worst.ms + clock.uncertaintyMs >= LIMIT_MS
      ? 'inconclusive'
      : 'pass';

const report = {
  test: 'every ball to every connected fan within one second',
  verdict,
  ...run,
  startedAt: startedAt.toISOString(),
  finishedAt: finishedAt.toISOString(),
  match,
  clients: clientCount,
  balls: { from, to, count: ballCount, storedInRange: stored.length },
  receipts: {
    expected: clientCount * ballCount,
    received: delays.length,
    missing: missing.length,
    duplicates,
    outOfOrder,
    disconnected,
    lateAtOrOver1000Ms: late,
  },
  delayMs: {
    min: round(sorted[0] ?? Number.NaN),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(worst.ms),
    worstClient: worst.client,
    worstSeq: worst.seq,
  },
  clock: { offsetMs: round(clock.offsetMs), uncertaintyMs: round(clock.uncertaintyMs) },
  longestGapBetweenBallsMs: Math.max(...gaps),
  server: serverHealth,
  missing: missing.slice(0, 50),
};
console.log(JSON.stringify(report, null, 2));
if (out) saveReport(out, report);
if (raw) {
  const rows = delays.map(({ client, seq, ms }) => `${client},${seq},${round(ms)}`);
  saveText(raw, ['client,seq,delay_ms', ...rows, ''].join('\n'));
}
process.exit(verdict === 'pass' ? 0 : 1);
