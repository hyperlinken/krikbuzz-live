import { randomBytes } from 'node:crypto';
import type { Logger as PinoLogger } from 'pino';
import { pino } from 'pino';

export type Logger = PinoLogger;

/** Identifies this process in logs, so two replicas can be told apart. */
export const INSTANCE_ID = randomBytes(4).toString('hex');

export function createLogger(level: string, role: string): Logger {
  return pino({
    level,
    base: { role, instance: INSTANCE_ID },
    timestamp: pino.stdTimeFunctions.isoTime,
    // A last line of defence. Nothing should log these in the first place.
    redact: {
      paths: ['*.password', '*.token', '*.email', '*.authorization', '*.cookie', '*.apiKey'],
      censor: '[redacted]',
    },
  });
}
