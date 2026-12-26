import type { Config } from './config.ts';
import { loadConfig, loadEnvFile } from './config.ts';
import type { Logger } from './log.ts';
import { createLogger } from './log.ts';

/** A wrong setting is the operator's to fix, so it gets a plain message and no stack trace. */
function readConfig(): Config {
  loadEnvFile();
  try {
    return loadConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

/** Starts a long-running process and stops it cleanly on Ctrl+C or a platform's stop signal. */
export async function run(
  role: string,
  start: (config: Config, log: Logger) => Promise<{ close: () => Promise<void> }>,
): Promise<void> {
  const config = readConfig();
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
