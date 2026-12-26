/**
 * After a day of cricket, is the history still complete and the first view still small?
 *   pnpm test:history --balls 36000 --out docs/evidence/history.json
 *
 * Bowls the balls into a throwaway database with the real writer, as fast as it goes, then starts
 * a server on that database and reads everything back from outside.
 */
import type { MatchSnapshot, StoredBall } from '@krikbuzz/contracts';
import { migrate } from '../apps/server/src/db/migrate.ts';
import { createPool } from '../apps/server/src/db/pool.ts';
import { advanceMatch } from '../apps/server/src/match/advance.ts';
import { seedMatch } from '../apps/server/src/match/seed.ts';
import {
  calibrateClock,
  describeRun,
  now,
  openListener,
  range,
  readHead,
  readOptions,
  round,
  saveReport,
} from './lib/probe.ts';
import { startServerProcess } from './lib/server-process.ts';
import { throwawayDatabase } from './lib/throwaway-database.ts';

const PORT = 4821;
const LIVE_FANS = 20;
const LIMIT_MS = 1000;
const FIRST_VIEW_LIMIT_BYTES = 200_000;

const options = readOptions({ balls: '36000', out: '' });
const count = Number(options.balls);
const run = describeRun(`http://127.0.0.1:${PORT}`);
const startedAt = new Date();
const databaseUrl = await throwawayDatabase('kb_history');
const pool = createPool({ url: databaseUrl, max: 1, name: 'history' });
await migrate(pool);
await seedMatch(pool, 'demo');
// Nothing here needs to survive a power cut, so the disk is not waited for.
await pool.query('SET synchronous_commit = off');
const bowling = now();
for (let i = 0; i < count; i += 1) {
  await advanceMatch(pool, 'demo', { intervalMs: 1000, trigger: 'admin' });
}
const bowledInMs = now() - bowling;
await pool.query('ANALYZE');
const { rows } = await pool.query<{ games: number; bytes: number }>(
  `SELECT (SELECT COUNT(*) FROM cycles WHERE status = 'complete')::int AS games,
          pg_database_size(current_database()) AS bytes`,
);
console.log(`Bowled ${count} balls in ${Math.round(bowledInMs / 1000)} s.`);

const server = await startServerProcess(PORT, { DATABASE_URL: databaseUrl });
const timed = async (path: string) => {
  const began = now();
  const text = await (await fetch(new URL(path, server.base))).text();
  return { ms: round(now() - began), bytes: Buffer.byteLength(text), text };
};

const clock = await calibrateClock(server.base);
const head = await readHead(server.base, 'demo');
const live = range(1, LIVE_FANS).map(() => openListener(server.base, 'demo', head));
await Promise.all(live.map((fan) => fan.synced));

const firstView = await timed('/api/matches/demo/state');
const state = JSON.parse(firstView.text) as MatchSnapshot;
const all = await timed('/api/matches/demo/balls?since=0');
const { balls } = JSON.parse(all.text) as { balls: StoredBall[] };
const catchUp = await timed(`/api/matches/demo/balls?since=${head - 250}`);

// One socket asks for everything from the first ball, while others are watching live.
const opened = now();
const patient = openListener(server.base, 'demo', 0);
await patient.synced;
const replayedInMs = now() - opened;
const last = await readHead(server.base, 'demo');
while (!patient.arrivals.has(last + 1)) await new Promise((next) => setTimeout(next, 50));
for (const fan of [patient, ...live]) fan.stop();

/** Adds up every innings again from single balls and compares it with the stored score. */
function wrongScores(): number {
  let key = '';
  let sum = { runs: 0, wickets: 0, legalBalls: 0 };
  let wrong = 0;
  for (const ball of balls) {
    const innings = `${ball.cycleId}:${ball.innings}`;
    if (innings !== key) sum = { runs: 0, wickets: 0, legalBalls: 0 };
    key = innings;
    sum.runs += ball.batRuns + ball.extras;
    sum.wickets += ball.wicket ? 1 : 0;
    sum.legalBalls += ball.legal ? 1 : 0;
    const { runs, wickets, legalBalls } = ball.score;
    if (runs !== sum.runs || wickets !== sum.wickets || legalBalls !== sum.legalBalls) wrong += 1;
  }
  return wrong;
}

const isWhole = (seqs: number[]) => String(seqs) === String(range(1, seqs.length));
const recent = JSON.parse((await timed(`/api/matches/demo/balls?since=${head}`)).text) as {
  balls: StoredBall[];
};
const liveDelays = live.flatMap((fan) =>
  recent.balls.flatMap((ball) => {
    const arrived = fan.arrivals.get(ball.seq);
    return arrived === undefined ? [] : [arrived + clock.offsetMs - Date.parse(ball.occurredAt)];
  }),
);
await server.kill();
await pool.end();

const report = {
  test: `${count} stored balls read back complete, with a small first view`,
  verdict: 'fail',
  ...run,
  target: 'a server process started by this script',
  startedAt: startedAt.toISOString(),
  written: {
    balls: count,
    completeGames: rows[0]?.games,
    seconds: round(bowledInMs / 1000),
    databaseMb: round((rows[0]?.bytes ?? 0) / 1e6),
  },
  scoresThatDisagreeWithARecount: wrongScores(),
  firstView: {
    ms: firstView.ms,
    kb: round(firstView.bytes / 1000),
    balls: state.recentBalls.length,
  },
  last250: { ms: catchUp.ms, kb: round(catchUp.bytes / 1000) },
  everythingOverHttp: {
    ms: all.ms,
    mb: round(all.bytes / 1e6),
    balls: balls.length,
    withoutAGap: isWhole(balls.map((ball) => ball.seq)),
  },
  everythingOverOneSocket: {
    ms: round(replayedInMs),
    balls: patient.order.length,
    withoutAGapIntoLive: isWhole(patient.order),
  },
  othersMeanwhile: { fans: LIVE_FANS, slowestLiveBallMs: round(Math.max(...liveDelays)) },
};
const passed =
  report.scoresThatDisagreeWithARecount === 0 &&
  report.everythingOverHttp.withoutAGap &&
  balls.length >= count &&
  report.everythingOverOneSocket.withoutAGapIntoLive &&
  patient.order.length > count &&
  firstView.bytes < FIRST_VIEW_LIMIT_BYTES &&
  liveDelays.length > 0 &&
  report.othersMeanwhile.slowestLiveBallMs < LIMIT_MS;
report.verdict = passed ? 'pass' : 'fail';
console.log(JSON.stringify(report, null, 2));
if (options.out) saveReport(options.out, report);
process.exit(passed ? 0 : 1);
