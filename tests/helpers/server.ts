import { loadConfig } from '../../apps/server/src/config.ts';
import type { Pool } from '../../apps/server/src/db/pool.ts';
import { startServer } from '../../apps/server/src/server.ts';
import { createTestDatabase, silent } from './database.ts';
import type { StubProvider } from './provider.ts';
import { startStubProvider } from './provider.ts';

export interface TestServer {
  base: string;
  pool: Pool;
  provider: StubProvider;
  /** Starts another replica on the same database. */
  replica: (env?: Record<string, string>) => Promise<{ base: string; close: () => Promise<void> }>;
  close: () => Promise<void>;
}

/** The real server on a fresh database. The timer and AI worker are off unless a test asks. */
export async function startTestServer(env: Record<string, string> = {}): Promise<TestServer> {
  const database = await createTestDatabase();
  const provider = await startStubProvider();
  const running = new Set<() => Promise<void>>();
  const replica = async (extra: Record<string, string> = {}) => {
    const config = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_URL: database.url,
      SIMULATOR_ENABLED: 'false',
      WORKER_INLINE: 'false',
      AI_PROVIDER: 'custom',
      AI_BASE_URL: provider.url,
      AI_API_KEY: 'test-key',
      AI_MODEL: 'stub-model',
      AI_TIMEOUT_MS: '500',
      ...env,
      ...extra,
    });
    const server = await startServer(config, silent);
    const close = async () => {
      if (running.delete(close)) await server.close();
    };
    running.add(close);
    return { base: `http://127.0.0.1:${server.port}`, close };
  };
  const { base } = await replica();
  return {
    base,
    pool: database.pool,
    provider,
    replica,
    close: async () => {
      await Promise.all([...running].map((close) => close()));
      await provider.close();
      await database.drop();
    },
  };
}
