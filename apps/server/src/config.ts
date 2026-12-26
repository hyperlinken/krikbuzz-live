import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

/** An empty variable means "not set", which is how most hosts and .env files express it. */
const optional = z
  .string()
  .trim()
  .transform((value) => value || undefined)
  .optional();

const origins = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  );

const environment = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['silent', 'fatal', 'error', 'warn', 'info', 'debug']).default('info'),
  HOST: z.string().default('0.0.0.0'),
  PORT: integer(3000, 0, 65_535),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_POOL_SIZE: integer(10, 2, 100),
  RUN_MIGRATIONS: flag(true),
  PUBLIC_ORIGIN: optional,
  WS_ALLOWED_ORIGINS: origins,
  WS_MAX_CONNECTIONS: integer(5000, 1, 1_000_000),
  /** How many reverse proxies sit in front, so that client addresses are read correctly. */
  TRUST_PROXY: integer(0, 0, 10),
  SIMULATOR_ENABLED: flag(true),
  // The brief promises a ball at least every three seconds.
  BALL_INTERVAL_MS: integer(2400, 100, 3000),
  WORKER_INLINE: flag(true),
  REDIS_URL: optional,
  AI_PROVIDER: z.enum(['none', 'gemini', 'groq', 'openrouter', 'custom']).default('none'),
  AI_API_KEY: optional,
  AI_MODEL: optional,
  AI_MODEL_COMMENTARY: optional,
  AI_BASE_URL: optional,
  AI_REASONING_EFFORT: optional,
  AI_TIMEOUT_MS: integer(4000, 500, 60_000),
  AI_COMMENTARY_RPM: integer(20, 1, 1000),
  AI_COMMENTARY_BATCH: integer(8, 1, 40),
  VAPID_PUBLIC_KEY: optional,
  VAPID_PRIVATE_KEY: optional,
  VAPID_SUBJECT: optional,
});

export type Config = z.output<typeof environment>;

/** Reads and checks the environment once at start-up. Stops with every problem listed at once. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = environment
    .superRefine((env, context) => {
      const fail = (name: string, message: string) =>
        context.addIssue({ code: 'custom', path: [name], message });
      if (env.AI_PROVIDER !== 'none') {
        if (!env.AI_API_KEY) fail('AI_API_KEY', `is required for ${env.AI_PROVIDER}`);
        if (!env.AI_MODEL) fail('AI_MODEL', `is required for ${env.AI_PROVIDER}`);
      }
      if (env.AI_PROVIDER === 'custom' && !env.AI_BASE_URL) {
        fail('AI_BASE_URL', 'is required for a custom provider');
      }
      if (env.NODE_ENV === 'production' && !env.PUBLIC_ORIGIN) {
        fail('PUBLIC_ORIGIN', 'is required in production, e.g. https://krikbuzz.example');
      }
    })
    .safeParse(source);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(
    (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
  );
  throw new Error(`Invalid configuration\n${problems.join('\n')}`);
}

/** Loads .env from the repository root if there is one. Real environment variables win. */
export function loadEnvFile(): void {
  const file = path.resolve(import.meta.dirname, '../../../.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
