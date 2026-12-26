import { createWorker } from './ai/worker.ts';
import type { Bus } from './realtime/bus.ts';
import { createRedisBus, localBus } from './realtime/bus.ts';
import { run } from './run.ts';

/** The AI worker on its own. Set WORKER_INLINE=false on the app when this is running. */
await run('worker', async (config, log) => {
  const bus: Bus = config.REDIS_URL
    ? await createRedisBus({ url: config.REDIS_URL, log, onHint: () => {}, onReconnect: () => {} })
    : localBus;
  const worker = createWorker(config, log, (matchId) => bus.publish({ matchId }));
  worker.start();
  log.info('ready');
  return {
    close: async () => {
      await worker.stop();
      await bus.close();
    },
  };
});
