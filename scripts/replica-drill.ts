/**
 * Two replicas, one match. Does every fan still get every ball, once and in order, while Redis is
 * down and after a replica dies?
 *   pnpm test:replicas --redis redis://localhost:6379 --out docs/evidence/replicas.json
 *
 * Starts its own replicas on a throwaway database. Without --redis it uses a small stand-in.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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
} from './lib/probe.ts';
import { startRedisStandIn, startSwitch } from './lib/redis-stand-in.ts';
import { throwawayDatabase } from './lib/throwaway-database.ts';

const LIMIT_MS = 1000;
const LONGEST_GAP_MS = 3000;
const PATIENCE_MS = 30_000;
const PORTS = [4801, 4802] as const;

const options = readOptions({ redis: '', clients: '50', interval: '1200', out: '' });
const databaseUrl = await throwawayDatabase('kb_drill');
const redis = options.redis
  ? { url: options.redis, close: async () => {} }
  : await startRedisStandIn();
const line = await startSwitch(redis.url);

interface Replica {
  base: string;
  kill: () => Promise<void>;
}

async function startReplica(port: number): Promise<Replica> {
  const child = spawn(process.execPath, ['apps/server/src/main.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      REDIS_URL: line.url,
      BALL_INTERVAL_MS: options.interval,
      AI_PROVIDER: 'none',
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  const isReady = () =>
    fetch(`${base}/api/ready`).then(
      (response) => response.ok,
      () => false,
    );
  const deadline = Date.now() + PATIENCE_MS;
  while (!(await isReady())) {
    if (Date.now() > deadline) throw new Error(`The replica on port ${port} did not start`);
    await sleep(100);
  }
  return {
    base,
    // No goodbye: the process is gone in the middle of whatever it was doing.
    kill: async () => {
      child.kill('SIGKILL');
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    },
  };
}

interface Fan {
  home: Replica;
  /** One entry for each time this fan connected. */
  visits: Listener[];
}

const allSeqs = (fan: Fan) => fan.visits.flatMap((visit) => visit.order);
const lastSeen = (fan: Fan) => Math.max(...allSeqs(fan));
const arrivalOf = (fan: Fan, seq: number) =>
  fan.visits.find((visit) => visit.arrivals.has(seq))?.arrivals.get(seq);

/** Everyone who was on a dead replica comes back on the other one, as the web app does. */
async function moveFans(from: Replica, to: Replica): Promise<number> {
  const stranded = fans.filter((fan) => fan.home === from);
  await Promise.all(
    stranded.map(async (fan) => {
      await sleep(Math.random() * 500);
      const visit = openListener(to.base, 'demo', lastSeen(fan));
      fan.home = to;
      fan.visits.push(visit);
      await visit.synced;
    }),
  );
  return stranded.length;
}

/** Times the next few balls to every fan. */
async function measure(name: string, count: number) {
  const { base } = fans[0]?.home ?? first;
  const from = (await readHead(base, 'demo')) + 1;
  const to = from + count - 1;
  const deadline = Date.now() + PATIENCE_MS;
  while (!fans.every((fan) => arrivalOf(fan, to) !== undefined)) {
    if (Date.now() > deadline) break;
    await sleep(50);
  }
  const stored = (await readBalls(base, 'demo', from - 1)).filter((ball) => ball.seq <= to);
  const delays = fans.flatMap((fan) =>
    stored.flatMap((ball) => {
      const arrived = arrivalOf(fan, ball.seq);
      return arrived === undefined
        ? []
        : [{ base: fan.home.base, ms: arrived + clock.offsetMs - Date.parse(ball.occurredAt) }];
    }),
  );
  const summary = (list: typeof delays) => {
    const sorted = list.map(({ ms }) => ms).sort((a, b) => a - b);
    return { p50: round(percentile(sorted, 50)), max: round(sorted.at(-1) ?? Number.NaN) };
  };
  const phase = {
    phase: name,
    balls: { from, to },
    receipts: { expected: fans.length * count, received: delays.length },
    late: delays.filter(({ ms }) => ms >= LIMIT_MS).length,
    delayMs: Object.fromEntries(
      [...new Set(delays.map(({ base: home }) => home))]
        .sort()
        .map((home) => [
          `replica ${PORTS.findIndex((port) => home.endsWith(String(port))) + 1}`,
          summary(delays.filter((delay) => delay.base === home)),
        ]),
    ),
  };
  console.log(JSON.stringify(phase));
  return phase;
}

const startedAt = new Date();
let first = await startReplica(PORTS[0]);
const second = await startReplica(PORTS[1]);
const clock = await calibrateClock(first.base);
const head = await readHead(first.base, 'demo');
const fans = range(1, Number(options.clients)).map<Fan>((index) => {
  const home = index % 2 === 0 ? second : first;
  return { home, visits: [openListener(home.base, 'demo', head)] };
});
await Promise.all(fans.map((fan) => fan.visits[0]?.synced));
console.log(`${fans.length} fans are connected, half on each replica.`);

const phases = [await measure('both replicas and Redis up', 8)];
await line.cut();
phases.push(await measure('Redis down', 8));
await line.restore();
await sleep(1000);
phases.push(await measure('Redis back', 4));
await first.kill();
const movedToSecond = await moveFans(first, second);
phases.push(await measure('replica 1 killed, its fans moved to replica 2', 5));
first = await startReplica(PORTS[0]);
await second.kill();
const movedToFirst = await moveFans(second, first);
phases.push(await measure('replica 2 killed, everyone moved to a new replica 1', 5));

const last = phases.at(-1)?.balls.to ?? 0;
const stored = (await readBalls(first.base, 'demo', head)).filter((ball) => ball.seq <= last);
const expected = String(stored.map((ball) => ball.seq));
const complete = fans.filter(
  (fan) => String(allSeqs(fan).filter((seq) => seq <= last)) === expected,
).length;
const gaps = stored
  .slice(1)
  .map((ball, index) => Date.parse(ball.occurredAt) - Date.parse(stored[index]?.occurredAt ?? ''));
const longestGap = Math.max(...gaps);
for (const fan of fans) fan.visits.at(-1)?.stop();
await first.kill();
await line.cut();
await redis.close();

const passed =
  expected === String(range(head + 1, last)) &&
  complete === fans.length &&
  phases.every(({ late, receipts }) => late === 0 && receipts.received === receipts.expected) &&
  longestGap <= LONGEST_GAP_MS;
const report = {
  test: 'two replicas keep every fan complete through a Redis outage and two replica deaths',
  verdict: passed ? 'pass' : 'fail',
  ...describeRun(first.base),
  target: 'two server processes started by this script',
  redis: options.redis ? 'a real server' : 'a stand-in that speaks Redis Pub/Sub',
  startedAt: startedAt.toISOString(),
  finishedAt: new Date().toISOString(),
  ballIntervalMs: Number(options.interval),
  balls: { from: head + 1, to: last },
  fans: {
    count: fans.length,
    moved: movedToSecond + movedToFirst,
    withEveryBallOnceInOrder: complete,
  },
  longestGapBetweenBallsMs: longestGap,
  phases,
};
console.log(JSON.stringify(report, null, 2));
if (options.out) saveReport(options.out, report);
process.exit(passed ? 0 : 1);
