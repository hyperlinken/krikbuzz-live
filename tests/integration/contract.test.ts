import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import type { AuthResponse, BallEvent, MatchListItem, StoredBall } from '@krikbuzz/contracts';
import { ballEvent, errorResponse } from '@krikbuzz/contracts/schemas';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { call, listen, newFan } from '../helpers/client.ts';
import type { TestDatabase } from '../helpers/database.ts';
import { createTestDatabase } from '../helpers/database.ts';
import type { StubProvider } from '../helpers/provider.ts';
import { startStubProvider } from '../helpers/provider.ts';

// T01 and T03: the public contract, checked from outside against `pnpm start` in its own process.

const run = promisify(execFile);
const PORT = 4100 + (process.pid % 800);
const base = `http://127.0.0.1:${PORT}`;
const ADMIN = { email: 'admin@test.example', password: 'only for this test' };

let database: TestDatabase;
let provider: StubProvider;
let app: ReturnType<typeof spawn>;
let env: NodeJS.ProcessEnv;

beforeAll(async () => {
  [database, provider] = await Promise.all([createTestDatabase(), startStubProvider()]);
  env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: database.url,
    HOST: '127.0.0.1',
    PORT: String(PORT),
    LOG_LEVEL: 'warn',
    BALL_INTERVAL_MS: '200',
    AI_PROVIDER: 'custom',
    AI_BASE_URL: provider.url,
    AI_API_KEY: 'test-key',
    AI_MODEL: 'stub-model',
  };
  const cli = (name: string, ...args: string[]) =>
    run('node', [`apps/server/src/cli/${name}.ts`, ...args], {
      env: { ...env, KRIKBUZZ_ADMIN_PASSWORD: ADMIN.password },
    });
  // Running these twice must be harmless, because deployments do.
  for (let i = 0; i < 2; i += 1) {
    await cli('migrate');
    await cli('seed');
  }
  await cli('create-admin', '--email', ADMIN.email, '--name', 'Admin');
  app = spawn('node', ['apps/server/src/main.ts'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const healthy = async () => expect((await call(base, 'GET', '/api/health')).status).toBe(200);
  await vi.waitFor(healthy, { timeout: 15_000, interval: 100 });
});
afterAll(async () => {
  app.kill();
  await once(app, 'exit');
  await provider.close();
  await database.drop();
});

const demo = async () =>
  (await call<{ matches: MatchListItem[] }>(base, 'GET', '/api/matches')).body.matches.find(
    (match) => match.id === 'demo',
  );

describe('public reads', () => {
  test('health is exactly the promised body', async () => {
    const reply = await call(base, 'GET', '/api/health');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ status: 'ok' });
  });

  test('there is one demo match and it moves with nobody watching', async () => {
    const { body } = await call<{ matches: MatchListItem[] }>(base, 'GET', '/api/matches');
    expect(body.matches.map((match) => match.id)).toEqual(['demo']);
    const before = body.matches[0]?.lastSeq ?? 0;
    expect(Number.isInteger(before)).toBe(true);
    await expect.poll(async () => (await demo())?.lastSeq).toBeGreaterThan(before + 2);
    const ready = await call(base, 'GET', '/api/ready');
    expect(ready.status).toBe(200);
  });

  test('balls come after since, in order, with every documented field', async () => {
    await expect.poll(async () => (await demo())?.lastSeq).toBeGreaterThan(8);
    const { body } = await call<{ balls: StoredBall[] }>(
      base,
      'GET',
      '/api/matches/demo/balls?since=3',
    );
    expect(Object.keys(body)).toEqual(['balls']);
    expect(body.balls[0]?.seq).toBe(4);
    body.balls.forEach((entry, index) => {
      expect(entry.seq).toBe(4 + index);
      ballEvent.parse(entry);
      expect(entry.commentary.text.length).toBeGreaterThan(0);
    });
    const everything = await call<{ balls: StoredBall[] }>(base, 'GET', '/api/matches/demo/balls');
    expect(everything.body.balls[0]?.seq).toBe(1);
  });

  test.each(['-1', '1.5', 'abc', '', '1e3', '99999999999999999999'])(
    'since=%s is a 400',
    async (since) => {
      const reply = await call(base, 'GET', `/api/matches/demo/balls?since=${since}`);
      expect([reply.status, reply.body.error.code]).toEqual([400, 'INVALID_CURSOR']);
    },
  );

  test('the leaderboard needs no login', async () => {
    const reply = await call<{ leaderboard: unknown[] }>(
      base,
      'GET',
      '/api/matches/demo/leaderboard',
    );
    expect(reply.status).toBe(200);
    expect(Array.isArray(reply.body.leaderboard)).toBe(true);
  });

  test.each([
    ['GET', '/api/matches/nope/balls?since=0', 'MATCH_NOT_FOUND'],
    ['GET', '/api/matches/nope/state', 'MATCH_NOT_FOUND'],
    ['GET', '/api/matches/nope/leaderboard', 'MATCH_NOT_FOUND'],
    ['GET', '/api/nothing-here', 'NOT_FOUND'],
    ['POST', '/api/health', 'NOT_FOUND'],
  ] as const)('%s %s is a JSON 404', async (method, path, code) => {
    const reply = await call(base, method, path);
    expect(reply.status).toBe(404);
    expect(errorResponse.parse(reply.body).error.code).toBe(code);
  });
});

test('the socket replays everything after since, then stays live', async () => {
  await expect.poll(async () => (await demo())?.lastSeq).toBeGreaterThan(6);
  const fan = listen(base, 'demo', 2);
  const live = ((await demo())?.lastSeq ?? 0) + 5;
  await fan.untilSeq(live);
  const seqs = fan.seqs();
  expect(seqs).toEqual(seqs.map((_, index) => 3 + index));
  for (const event of fan.balls()) {
    expect(event.type).toBe('ball');
    ballEvent.parse(event);
  }
  await fan.close();
  const { body } = await call<{ balls: StoredBall[] }>(
    base,
    'GET',
    '/api/matches/demo/balls?since=2',
  );
  const stored: BallEvent[] = body.balls
    .slice(0, seqs.length)
    .map(({ commentary: _, ...rest }) => rest);
  expect(fan.balls()).toEqual(stored);
});

describe('writes', () => {
  let fan: AuthResponse;
  beforeAll(async () => {
    fan = await newFan(base);
  });

  test('login returns a token and the user', async () => {
    const reply = await call<AuthResponse>(base, 'POST', '/api/auth/login', { body: ADMIN });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      token: expect.any(String),
      user: { id: expect.any(String), email: ADMIN.email, name: 'Admin', role: 'admin' },
    });
  });

  test('a pick needs a login and exactly the three documented fields', async () => {
    const send = (token?: string) =>
      demo().then((match) =>
        call(base, 'POST', '/api/matches/demo/predictions', {
          token,
          body: {
            innings: match?.openPrediction.innings,
            over: match?.openPrediction.over,
            bucket: '6-10',
          },
        }),
      );
    expect((await send()).status).toBe(401);
    // The over can close between reading the target and sending the pick, so try until it lands.
    await expect.poll(async () => (await send(fan.token)).status).toBe(201);
  });

  test('chat needs a login, stores a message and blocks abuse with 422', async () => {
    const say = (text: string, token?: string) =>
      call<{ message: { text: string } }>(base, 'POST', '/api/matches/demo/chat', {
        token,
        body: { text },
      });
    expect((await say('hello')).status).toBe(401);
    const posted = await say('Great shot, what a finish!', fan.token);
    expect([posted.status, posted.body.message.text]).toEqual([201, 'Great shot, what a finish!']);
    expect((await say('You worthless idiot, shut up.', fan.token)).status).toBe(422);
    expect((await say('', fan.token)).status).toBe(400);
  });

  test('ask answers without a login, and says so when it cannot', async () => {
    const ask = (question: unknown) =>
      call<{ answer: string }>(base, 'POST', '/api/matches/demo/ask', { body: { question } });
    const good = await ask('Who is the top scorer?');
    expect(good.status).toBe(200);
    expect(Object.keys(good.body)).toEqual(['answer']);
    expect(Number(good.headers.get('x-as-of-seq'))).toBeGreaterThan(0);
    const refused = await ask('What is the wind speed at the stadium?');
    expect([refused.status, refused.body.answer]).toEqual([
      200,
      expect.stringContaining('can’t answer'),
    ]);
    expect((await ask(42)).status).toBe(400);
  });

  test('simulate is for admins', async () => {
    const step = (token?: string, body?: unknown) =>
      call<{ ball: BallEvent }>(base, 'POST', '/api/matches/demo/simulate', { token, body });
    expect((await step()).status).toBe(401);
    expect((await step(fan.token)).status).toBe(403);
    const admin = (await call<AuthResponse>(base, 'POST', '/api/auth/login', { body: ADMIN })).body;
    const bowled = await step(admin.token, {});
    expect(bowled.status).toBe(200);
    ballEvent.parse(bowled.body.ball);
    expect((await step(admin.token)).status).toBe(200);
  });

  test('broken and oversized bodies get JSON errors', async () => {
    const send = (body: string) => call(base, 'POST', '/api/auth/login', { body });
    const broken = await send('{"email":');
    expect([broken.status, broken.body.error.code]).toEqual([400, 'INVALID_JSON']);
    const huge = await send(JSON.stringify({ email: 'x'.repeat(10_000) }));
    expect([huge.status, huge.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
  });
});
