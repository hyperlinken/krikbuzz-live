import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEMO_MATCH_ID } from '@krikbuzz/contracts';
import { AskService } from './ai/ask/service.ts';
import { createModel } from './ai/model.ts';
import { createWorker } from './ai/worker.ts';
import { authRoutes } from './auth/routes.ts';
import { Moderator } from './chat/moderation.ts';
import type { Config } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool } from './db/pool.ts';
import { createApp } from './http/app.ts';
import { statusRoutes } from './http/status.ts';
import type { Logger } from './log.ts';
import { matchRoutes } from './match/routes.ts';
import { Scheduler } from './match/scheduler.ts';
import { seedMatch } from './match/seed.ts';
import { createRedisBus } from './realtime/bus.ts';
import { Hub } from './realtime/hub.ts';

/** Enough for the ball writer and the hub's shared reads, which must never queue behind fans. */
const FEED_CONNECTIONS = 4;
const SHUTDOWN_GRACE_MS = 5000;
/** Reading a match over HTTP counts as watching it for this long. */
const VISIT_MS = 120_000;

export interface RunningServer {
  port: number;
  close: () => Promise<void>;
}

/** Builds and starts one replica: HTTP, sockets, the ball timer and, by default, the AI worker. */
export async function startServer(config: Config, log: Logger): Promise<RunningServer> {
  const onError = (error: Error) => log.warn({ err: error }, 'idle database connection lost');
  const connect = (name: string, max: number) =>
    createPool({ url: config.DATABASE_URL, name, max, onError });
  const pool = connect('api', config.DATABASE_POOL_SIZE);
  const feedPool = connect('feed', FEED_CONNECTIONS);

  if (config.RUN_MIGRATIONS) {
    const applied = await migrate(pool);
    if (applied.length > 0) log.info({ applied }, 'migrated');
  }
  if (await seedMatch(pool, DEMO_MATCH_ID)) log.info('created the demo match');

  const model = createModel(config);
  if (!model) {
    log.warn('AI_PROVIDER is not set: no AI commentary, rule-based Ask, chat cannot be moderated');
  }
  const hub = new Hub({
    pool: feedPool,
    log,
    allowedOrigins: [...config.WS_ALLOWED_ORIGINS, config.PUBLIC_ORIGIN ?? []].flat(),
    maxConnections: config.WS_MAX_CONNECTIONS,
  });
  if (config.REDIS_URL) {
    const bus = await createRedisBus({
      url: config.REDIS_URL,
      log,
      onHint: (hint) => hub.receive(hint),
      onReconnect: () => hub.reconcile(),
    });
    hub.useBus(bus);
  }
  const scheduler = config.SIMULATOR_ENABLED
    ? new Scheduler({
        pool: feedPool,
        matchId: DEMO_MATCH_ID,
        intervalMs: config.BALL_INTERVAL_MS,
        onBall: (ball) => hub.publishBall(ball),
        log,
      })
    : null;
  let lastVisit = 0;
  const isWatched = () => hub.stats().sockets > 0 || Date.now() - lastVisit < VISIT_MS;
  const worker = config.WORKER_INLINE
    ? createWorker(config, log, {
        onEvents: (matchId) => hub.publishEvents(matchId),
        isWanted: () => config.AI_COMMENTARY_ALWAYS || isWatched(),
      })
    : null;

  const app = createApp({
    log,
    trustProxy: config.TRUST_PROXY,
    routes: [
      ['/', statusRoutes({ pool, hub, scheduler })],
      ['/auth', authRoutes(pool, config.NODE_ENV === 'production')],
      [
        '/matches',
        matchRoutes({
          pool,
          hub,
          ask: new AskService({ pool, model, log, timeoutMs: config.AI_TIMEOUT_MS }),
          moderator: new Moderator({ model, log, timeoutMs: config.AI_TIMEOUT_MS }),
          log,
          ballIntervalMs: config.BALL_INTERVAL_MS,
          onVisit: () => {
            lastVisit = Date.now();
          },
        }),
      ],
    ],
  });
  const server = createServer(app);
  // Longer than common proxy idle timeouts, so the proxy is always the side that hangs up.
  server.keepAliveTimeout = 75_000;
  hub.attach(server);
  server.listen(config.PORT, config.HOST);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  scheduler?.start();
  worker?.start();
  log.info({ port }, 'ready');

  return {
    port,
    close: async () => {
      // The last ball is committed and announced before any fan is told to reconnect.
      await scheduler?.stop();
      const closed = once(server, 'close');
      server.close();
      await hub.close();
      server.closeIdleConnections();
      const timer = setTimeout(() => server.closeAllConnections(), SHUTDOWN_GRACE_MS);
      await Promise.all([closed, worker?.stop()]);
      clearTimeout(timer);
      await Promise.all([pool.end(), feedPool.end()]);
      log.info('stopped');
    },
  };
}
