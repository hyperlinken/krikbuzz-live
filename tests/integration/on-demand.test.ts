import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MatchSnapshot } from '@krikbuzz/contracts';
import { WS_CLOSE } from '@krikbuzz/contracts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { loadConfig } from '../../apps/server/src/config.ts';
import { closePool, createPool } from '../../apps/server/src/db/pool.ts';
import { createOnDemandServer } from '../../apps/server/src/on-demand-server.ts';
import { call, listen, refusedUpgrade } from '../helpers/client.ts';
import type { TestDatabase } from '../helpers/database.ts';
import { createTestDatabase, silent } from '../helpers/database.ts';

// The server as it runs on Vercel, where nothing may be left open once the last fan has gone.

const LINGER_MS = 300;
const VISIT_MS = 1000;
let database: TestDatabase;
let base: string;
let stop: () => Promise<void>;
const awake = new Set<Promise<void>>();

beforeAll(async () => {
  database = await createTestDatabase();
  const { server, close } = createOnDemandServer({
    config: loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      BALL_INTERVAL_MS: '100',
      WS_MAX_AGE_SECONDS: '2',
      IDLE_PAUSE_MINUTES: '30',
    }),
    log: silent,
    stayAwake: (promise) => {
      awake.add(promise);
      promise.then(() => awake.delete(promise));
    },
    visitMs: VISIT_MS,
    lingerMs: LINGER_MS,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = async () => {
    server.closeAllConnections();
    server.close();
    await close();
  };
});
afterAll(async () => {
  await stop();
  await database.drop();
});

const connections = async () => {
  const { rows } = await database.pool.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM pg_stat_activity
     WHERE datname = current_database() AND application_name IN
       ('krikbuzz-api', 'krikbuzz-feed', 'krikbuzz-worker')`,
  );
  return rows[0]?.count;
};
const lastSeq = async () => {
  const { rows } = await database.pool.query<{ last_seq: number }>(
    `SELECT last_seq FROM matches WHERE id = 'demo'`,
  );
  return rows[0]?.last_seq ?? 0;
};
/** The state in which a host may freeze the process: no work promised, no database held. */
const asleep = async () => {
  await expect.poll(() => awake.size, { timeout: 10_000 }).toBe(0);
  expect(await connections()).toBe(0);
};

test('closing a pool waits until its connections are gone, not just asked to go', async () => {
  const pool = createPool({ url: database.url, name: 'closing', max: 5 });
  await Promise.all(Array.from({ length: 5 }, () => pool.query('SELECT pg_sleep(0.05)')));
  let gone = 0;
  pool.on('remove', () => {
    gone += 1;
  });
  await closePool(pool);
  expect(gone).toBe(5);
});

test('an uptime check wakes nothing', async () => {
  const reply = await call(base, 'GET', '/api/health');
  expect(reply).toMatchObject({ status: 200, body: { status: 'ok' } });
  expect(await connections()).toBe(0);
});

test('one request starts the match, which then stops by itself with nothing left open', async () => {
  const { status, body } = await call<MatchSnapshot>(base, 'GET', '/api/matches/demo/state');
  expect(status).toBe(200);
  expect(body.idlePauseMinutes).toBe(30);
  // Someone who only polls still sees the match move.
  await expect.poll(lastSeq).toBeGreaterThan(body.lastSeq + 3);
  await asleep();
  const stopped = await lastSeq();
  await sleep(500);
  expect(await lastSeq()).toBe(stopped);
});

test('a fan who returns after the pause gets the same game from the next ball', async () => {
  const before = await lastSeq();
  const fan = listen(base, 'demo', before);
  await fan.untilSeq(before + 5);
  const first = fan.seqs();
  expect(first).toEqual(Array.from({ length: first.length }, (_, index) => before + 1 + index));
  await fan.close();
  await asleep();
});

test('a long connection is renewed, and no ball is lost on the way', async () => {
  const since = await lastSeq();
  const first = listen(base, 'demo', since);
  expect(await first.closed).toEqual({ code: WS_CLOSE.renew });
  const last = first.seqs().at(-1) ?? 0;
  const second = listen(base, 'demo', last);
  await second.untilSeq(last + 5);
  const seen = [...first.seqs(), ...second.seqs()];
  expect(seen).toEqual(Array.from({ length: seen.length }, (_, index) => since + 1 + index));
  await second.close();
});

test('a refused socket does not keep the match running', async () => {
  expect(await refusedUpgrade(base, '/ws?matchId=nope')).toBe(404);
  await asleep();
});
