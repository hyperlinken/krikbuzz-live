import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEMO_MATCH_ID } from '@krikbuzz/contracts';
import type { Express } from 'express';
import { AskService } from './ai/ask/service.ts';
import { createModel } from './ai/model.ts';
import { createWorker } from './ai/worker.ts';
import { authRoutes } from './auth/routes.ts';
import { Moderator } from './chat/moderation.ts';
import type { Config } from './config.ts';
import { migrate } from './db/migrate.ts';
import { closePool, createPool } from './db/pool.ts';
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

export interface Replica {
  app: Express;
  hub: Hub;
  /** `drained` runs once the fans are gone, and the database stays open until it resolves. */
  close: (drained?: () => Promise<void>) => Promise<void>;
}

/** Builds one replica and starts its ball timer and, by default, its AI worker. */
export async function createReplica(config: Config, log: Logger): Promise<Replica> {
  const onError = (error: Error) => log.warn({ err: error }, 'idle database connection lost');
  const connect = (name: string, max: number) =>
    createPool({
      url: config.DATABASE_URL,
      pooled: config.DATABASE_POOLED,
      name,
      max,
      onError,
    });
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
    maxAgeMs: config.WS_MAX_AGE_SECONDS * 1000,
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
          moderator: new Moderator({
            model: createModel(config, config.AI_MODEL_CHAT),
            log,
            timeoutMs: config.AI_TIMEOUT_MS,
          }),
          log,
          ballIntervalMs: config.BALL_INTERVAL_MS,
          idlePauseMinutes: config.IDLE_PAUSE_MINUTES,
          onVisit: () => {
            lastVisit = Date.now();
          },
        }),
      ],
    ],
  });
  scheduler?.start();
  worker?.start();

  return {
    app,
    hub,
    close: async (drained) => {
      // The last ball is committed and announced before any fan is told to reconnect.
      await scheduler?.stop();
      await hub.close();
      await Promise.all([drained?.(), worker?.stop()]);
      await Promise.all([closePool(pool), closePool(feedPool)]);
      log.info('stopped');
    },
  };
}

export interface RunningServer {
  port: number;
  close: () => Promise<void>;
}

/** Runs one replica behind its own HTTP server, for as long as the process lives. */
export async function startServer(config: Config, log: Logger): Promise<RunningServer> {
  const replica = await createReplica(config, log);
  const server = createServer(replica.app);
  // Longer than common proxy idle timeouts, so the proxy is always the side that hangs up.
  server.keepAliveTimeout = 75_000;
  replica.hub.attach(server);
  server.listen(config.PORT, config.HOST);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  log.info({ port }, 'ready');

  return {
    port,
    close: async () => {
      const closed = once(server, 'close');
      server.close();
      await replica.close(async () => {
        server.closeIdleConnections();
        const timer = setTimeout(() => server.closeAllConnections(), SHUTDOWN_GRACE_MS);
        await closed;
        clearTimeout(timer);
      });
    },
  };
}
