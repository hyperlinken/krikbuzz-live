import { loadConfig } from '../../apps/server/src/config.ts';
import { createLogger } from '../../apps/server/src/log.ts';
import { startServer } from '../../apps/server/src/server.ts';
import { throwawayDatabase } from '../../scripts/lib/throwaway-database.ts';
import { startStubProvider } from '../helpers/provider.ts';

/**
 * The real server for browser tests: a fresh database, a match that runs by itself at a faster
 * pace, and the stub AI provider. Nothing here can choose what is bowled.
 */
const provider = await startStubProvider();
const { port } = await startServer(
  loadConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: process.env.E2E_PORT ?? '3100',
    DATABASE_URL: await throwawayDatabase('kb_e2e'),
    BALL_INTERVAL_MS: '1000',
    AI_PROVIDER: 'custom',
    AI_BASE_URL: provider.url,
    AI_API_KEY: 'test-key',
    AI_MODEL: 'stub-model',
    AI_COMMENTARY_RPM: '600',
  }),
  createLogger('error', 'e2e'),
);
console.log(`Match server for browser tests on port ${port}`);
