/**
 * Does the match keep going when nobody is watching?
 *   pnpm test:idle --base https://your-host --minutes 20
 *
 * Makes no request for the whole wait, then reads back what was bowled meanwhile. A host that puts
 * an idle app to sleep shows up as a long gap. Most of them do so after 15 minutes.
 *
 * With an admin's token in ADMIN_TOKEN, the report also proves that nobody else was connected.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import {
  describeRun,
  getJson,
  readBalls,
  readDiagnostics,
  readHead,
  readOptions,
  round,
  saveReport,
} from './lib/probe.ts';

const SLOWEST_BALL_MS = 3000;

const options = readOptions({
  base: 'http://localhost:3000',
  match: 'demo',
  minutes: '20',
  out: '',
});
const { base = '', match = '', out = '' } = options;
const minutes = Number(options.minutes);
const token = process.env.ADMIN_TOKEN;
const run = describeRun(base);
const countFans = async () =>
  token ? (await readDiagnostics(base, token))?.sockets.sockets : null;

const startedAt = new Date();
const fansBefore = await countFans();
const head = await readHead(base, match);
console.log(`Ball ${head}. Leaving the match alone for ${minutes} min.`);
await sleep(minutes * 60_000);

const { now: serverTime } = await getJson<{ now: string }>(base, '/api/time');
const balls = await readBalls(base, match, head - 1);
const fansAfter = await countFans();
const times = balls.map((ball) => Date.parse(ball.occurredAt));
// If the match has stopped, its last gap is the one still open when we came back.
const gaps = [...times, Date.parse(serverTime)].slice(1).map((time, i) => time - (times[i] ?? 0));
const longestGapMs = round(Math.max(...gaps));
const wasEmpty = fansBefore === 0 && fansAfter === 0;
const steady =
  balls.length > 1 &&
  balls.every((ball, index) => ball.seq === head + index) &&
  longestGapMs <= SLOWEST_BALL_MS;

const report = {
  test: 'a ball at least every three seconds while nobody is watching',
  verdict: !steady ? 'fail' : token && !wasEmpty ? 'inconclusive' : 'pass',
  ...run,
  startedAt: startedAt.toISOString(),
  finishedAt: new Date().toISOString(),
  match,
  minutes,
  connectedFans: token
    ? { before: fansBefore ?? 'unknown', after: fansAfter ?? 'unknown' }
    : 'not recorded: ADMIN_TOKEN was not set',
  balls: { from: head, to: balls.at(-1)?.seq ?? head, bowled: balls.length - 1 },
  longestGapMs,
};
console.log(JSON.stringify(report, null, 2));
if (out) saveReport(out, report);
process.exit(report.verdict === 'pass' ? 0 : 1);
