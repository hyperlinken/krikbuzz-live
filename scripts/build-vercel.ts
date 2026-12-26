/**
 * Builds the app for Vercel: the web app as static files, and the server as one function that
 * answers both /api and /ws. Vercel runs this as its build command and deploys `.vercel/output`.
 * Format: https://vercel.com/docs/build-output-api
 */
import { execFileSync } from 'node:child_process';
import { cp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { build } from 'rolldown';
import { migrate } from '../apps/server/src/db/migrate.ts';
import { createPool, limitRole } from '../apps/server/src/db/pool.ts';
import { securityHeaders } from '../apps/server/src/http/app.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUTPUT = path.join(ROOT, '.vercel/output');
const FUNCTION = path.join(OUTPUT, 'functions/server.func');
/** The same folder as in the source tree, because root.ts finds the migrations from there. */
const ENTRY = 'apps/server/src/vercel.mjs';
/** The Hobby plan allows one region. It has to be the one the database is in. */
const REGION = process.env.FUNCTION_REGION || 'sin1';

/** The static files are not served by Express, so they are given the headers it would have sent. */
function pageHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = String(value);
    },
    removeHeader: () => {},
  };
  securityHeaders(
    {} as IncomingMessage as never,
    response as unknown as ServerResponse as never,
    () => {},
  );
  if (!headers['Content-Security-Policy']) throw new Error('No security headers were collected');
  return headers;
}

/** Neon and Supabase each announce a direct address besides the pooler that the app uses. */
async function prepareDatabase(): Promise<void> {
  const { VERCEL_ENV, DATABASE_URL_UNPOOLED, POSTGRES_URL_NON_POOLING } = process.env;
  if (VERCEL_ENV !== 'production') return console.log('Not a production build: no migrations');
  const url = DATABASE_URL_UNPOOLED || POSTGRES_URL_NON_POOLING;
  if (!url) throw new Error('DATABASE_URL_UNPOOLED is required, to migrate the database');
  const pool = createPool({ url, max: 1, name: 'build' });
  try {
    const applied = await migrate(pool);
    await limitRole(pool);
    console.log(applied.length > 0 ? `Migrated: ${applied.join(', ')}` : 'Nothing to migrate');
  } finally {
    await pool.end();
  }
}

const json = (file: string, value: unknown) =>
  writeFile(path.join(OUTPUT, file), `${JSON.stringify(value, null, 2)}\n`);

execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], {
  cwd: path.join(ROOT, 'apps/web'),
  stdio: 'inherit',
});
await rm(OUTPUT, { recursive: true, force: true });
await mkdir(FUNCTION, { recursive: true });

await build({
  input: path.join(ROOT, 'apps/server/src/vercel.ts'),
  platform: 'node',
  // Argon2 is a compiled library. The others are optional extras that are not installed.
  external: [/^@node-rs\//, 'pg-native', 'bufferutil', 'utf-8-validate'],
  output: { file: path.join(FUNCTION, ENTRY), format: 'esm', codeSplitting: false },
});
const argon2 = await realpath(path.join(ROOT, 'apps/server/node_modules/@node-rs/argon2'));
await Promise.all([
  cp(path.join(ROOT, 'apps/web/dist'), path.join(OUTPUT, 'static'), { recursive: true }),
  cp(path.join(ROOT, 'db'), path.join(FUNCTION, 'db'), { recursive: true }),
  // pnpm keeps the build for this machine's processor next to the package itself.
  cp(path.dirname(argon2), path.join(FUNCTION, 'node_modules/@node-rs'), {
    recursive: true,
    dereference: true,
  }),
  json('functions/server.func/.vc-config.json', {
    runtime: 'nodejs24.x',
    launcherType: 'Nodejs',
    handler: ENTRY,
    maxDuration: 300,
    regions: [REGION],
    supportsResponseStreaming: true,
  }),
  json('config.json', {
    version: 3,
    routes: [
      { src: '/(?:api(?:/.*)?|ws)', dest: '/server' },
      { src: '/.*', headers: pageHeaders(), continue: true },
      {
        src: '/assets/.*',
        headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
        continue: true,
      },
      { handle: 'filesystem' },
      { src: '/.*', dest: '/index.html' },
    ],
  }),
]);
// Last, so that a build that fails has not touched the live database.
await prepareDatabase();
console.log(`Built .vercel/output for region ${REGION}`);
