import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DEMO_MATCH_ID } from '@krikbuzz/contracts';
import { Router } from 'express';
import { countJobs } from '../ai/jobs.ts';
import { requireUser } from '../auth/guard.ts';
import { pendingMigrations } from '../db/migrate.ts';
import type { Pool } from '../db/pool.ts';
import { INSTANCE_ID } from '../log.ts';
import type { Scheduler } from '../match/scheduler.ts';
import type { Hub } from '../realtime/hub.ts';

/** The demo is stuck if its next ball is this overdue. */
const STALLED_MS = 10_000;

export interface StatusOptions {
  pool: Pool;
  hub: Hub;
  scheduler: Scheduler | null;
}

async function readiness(pool: Pool) {
  const [pending, demo] = await Promise.all([
    pendingMigrations(pool),
    pool.query<{ overdue_ms: number }>(
      `SELECT (EXTRACT(EPOCH FROM clock_timestamp() - next_due_at) * 1000)::float8 AS overdue_ms
       FROM matches WHERE id = $1`,
      [DEMO_MATCH_ID],
    ),
  ]);
  const overdue = demo.rows[0]?.overdue_ms ?? Number.POSITIVE_INFINITY;
  return { database: true, migrations: pending === 0, liveMatch: overdue < STALLED_MS };
}

/** How many recent balls carry a model-written line, so coverage is measured and not assumed. */
async function commentaryCoverage(pool: Pool) {
  const { rows } = await pool.query<{ balls: number; ai: number }>(
    `SELECT COUNT(*)::int AS balls, COUNT(t.ball_seq)::int AS ai
     FROM balls b LEFT JOIN commentary t ON t.match_id = b.match_id AND t.ball_seq = b.seq
     WHERE b.match_id = $1
       AND b.seq > (SELECT last_seq FROM matches WHERE id = $1) - 1000`,
    [DEMO_MATCH_ID],
  );
  return rows[0];
}

export function statusRoutes({ pool, hub, scheduler }: StatusOptions): Router {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const router = Router();

  router.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });

  router.get('/ready', async (_request, response) => {
    const checks = await readiness(pool).catch(() => ({
      database: false,
      migrations: false,
      liveMatch: false,
    }));
    const ready = Object.values(checks).every(Boolean);
    response.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not ready', checks });
  });

  // Ball timestamps come from the database clock, so the load probe calibrates against it.
  router.get('/time', async (_request, response) => {
    const { rows } = await pool.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    response.json({ now: rows[0]?.now.toISOString() });
  });

  router.get('/admin/diagnostics', async (request, response) => {
    await requireUser(pool, request, 'admin');
    const [jobs, coverage] = await Promise.all([countJobs(pool), commentaryCoverage(pool)]);
    const ms = (nanoseconds: number) => Math.round(nanoseconds / 1e4) / 100;
    response.json({
      instance: INSTANCE_ID,
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage.rss() / 1e6),
      eventLoopDelayMs: {
        p50: ms(loop.percentile(50)),
        p99: ms(loop.percentile(99)),
        max: ms(loop.max),
      },
      connections: { open: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      sockets: hub.stats(),
      simulator: scheduler?.stats() ?? null,
      jobs,
      commentary: { ofLast: coverage?.balls ?? 0, writtenByAi: coverage?.ai ?? 0 },
    });
  });

  return router;
}
