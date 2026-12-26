/**
 * Can a silent AI provider hold up a single ball?
 *   pnpm test:outage --out docs/evidence/ai-outage.json
 *
 * Starts its own server on a throwaway database, with a stand-in provider that stops answering
 * for 15 seconds while 50 fans watch. Afterwards every ball must still get exactly one line.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { StoredBall } from '@krikbuzz/contracts';
import { startStubProvider } from '../tests/helpers/provider.ts';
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
import { startServerProcess } from './lib/server-process.ts';
import { throwawayDatabase } from './lib/throwaway-database.ts';

const LIMIT_MS = 1000;
const LONGEST_GAP_MS = 3000;
const CATCH_UP_MS = 45_000;
const PORT = 4811;

const options = readOptions({ clients: '50', interval: '1200', seconds: '15', out: '' });
const run = describeRun(`http://127.0.0.1:${PORT}`);
const provider = await startStubProvider();
const server = await startServerProcess(PORT, {
  DATABASE_URL: await throwawayDatabase('kb_outage'),
  BALL_INTERVAL_MS: options.interval ?? '',
  AI_PROVIDER: 'custom',
  AI_BASE_URL: provider.url,
  AI_API_KEY: 'test-key',
  AI_MODEL: 'stub-model',
  AI_COMMENTARY_RPM: '120',
});
const clock = await calibrateClock(server.base);
const startedAt = new Date();
const head = await readHead(server.base, 'demo');
const fans = range(1, Number(options.clients)).map(() => openListener(server.base, 'demo', head));
await Promise.all(fans.map((fan) => fan.synced));

await sleep(5000);
const silentFrom = await readHead(server.base, 'demo');
provider.answer('commentary', () => 'hang');
await sleep(Number(options.seconds) * 1000);
provider.answer('commentary');
const silentTo = await readHead(server.base, 'demo');
await sleep(5000);
const last = await readHead(server.base, 'demo');

const hasLine = (ball: StoredBall) => ball.commentary.source === 'ai';
const balls = async () =>
  (await readBalls(server.base, 'demo', head)).filter((ball) => ball.seq <= last);
const recovering = Date.now();
while (!(await balls()).every(hasLine) && Date.now() - recovering < CATCH_UP_MS) await sleep(250);
const stored = await balls();
const caughtUpMs = Date.now() - recovering + 5000;
await sleep(500);
for (const fan of fans) fan.stop();
await server.kill();
await provider.close();

const delays = fans.flatMap((fan) =>
  stored.flatMap((ball) => {
    const arrived = fan.arrivals.get(ball.seq);
    const during = ball.seq > silentFrom && ball.seq <= silentTo;
    return arrived === undefined
      ? []
      : [{ during, ms: arrived + clock.offsetMs - Date.parse(ball.occurredAt) }];
  }),
);
const summary = (list: typeof delays) => {
  const sorted = list.map(({ ms }) => ms).sort((a, b) => a - b);
  return { p50: round(percentile(sorted, 50)), max: round(sorted.at(-1) ?? Number.NaN) };
};
const longestGap = Math.max(
  ...stored
    .slice(1)
    .map((ball, i) => Date.parse(ball.occurredAt) - Date.parse(stored[i]?.occurredAt ?? '')),
);
const expected = String(range(head + 1, last));
const complete = fans.filter(
  (fan) => String(fan.order.filter((seq) => seq <= last)) === expected,
).length;
// A line can also arrive for a ball that was bowled just before the fans joined.
const linesOf = (fan: Listener) => fan.lines.filter((seq) => seq > head && seq <= last);
const oneLineEach = fans.filter(
  (fan) => String(linesOf(fan).sort((a, b) => a - b)) === expected,
).length;
const withLine = stored.filter(hasLine).length;
const passed =
  complete === fans.length &&
  oneLineEach === fans.length &&
  withLine === stored.length &&
  delays.every(({ ms }) => ms < LIMIT_MS) &&
  longestGap <= LONGEST_GAP_MS;

const report = {
  test: `balls keep their pace while the AI provider is silent for ${options.seconds} seconds`,
  verdict: passed ? 'pass' : 'fail',
  ...run,
  target: 'a server process started by this script',
  provider: 'a stand-in used only by tests, not a real model',
  startedAt: startedAt.toISOString(),
  ballIntervalMs: Number(options.interval),
  fans: { count: fans.length, withEveryBallOnceInOrder: complete, withOneLinePerBall: oneLineEach },
  balls: { from: head + 1, to: last, bowledDuringTheSilence: silentTo - silentFrom },
  longestGapBetweenBallsMs: longestGap,
  delayMs: {
    whileAnswering: summary(delays.filter(({ during }) => !during)),
    whileSilent: summary(delays.filter(({ during }) => during)),
  },
  commentary: { ballsWithALine: withLine, allFilledInWithinMs: caughtUpMs },
};
console.log(JSON.stringify(report, null, 2));
if (options.out) saveReport(options.out, report);
process.exit(passed ? 0 : 1);
