import type { Config } from './config.ts';
import { loadConfig, loadEnvFile } from './config.ts';
import type { Logger } from './log.ts';
import { createLogger } from './log.ts';

/** Starts a long-running process and stops it cleanly on Ctrl+C or a platform's stop signal. */
export async function run(
  role: string,
  start: (config: Config, log: Logger) => Promise<{ close: () => Promise<void> }>,
): Promise<void> {
  loadEnvFile();
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, role);
  const running = await start(config, log);
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'stopping');
    await running.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
