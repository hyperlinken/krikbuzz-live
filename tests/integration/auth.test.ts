import type { AuthResponse } from '@krikbuzz/contracts';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createUser } from '../../apps/server/src/auth/accounts.ts';
import { call, newFan } from '../helpers/client.ts';
import type { TestServer } from '../helpers/server.ts';
import { startTestServer } from '../helpers/server.ts';

// T02: accounts, sessions and roles, enforced by the server.

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

const signup = (body: unknown) =>
  call<AuthResponse>(server.base, 'POST', '/api/auth/signup', { body });
const login = (email: string, password: string) =>
  call<AuthResponse>(server.base, 'POST', '/api/auth/login', { body: { email, password } });
const simulate = (token?: string) =>
  call<{ ball: { seq: number } }>(server.base, 'POST', '/api/matches/demo/simulate', { token });
const myPicks = (token?: string) =>
  call(server.base, 'GET', '/api/matches/demo/predictions/me', { token });
const cookieOf = (headers: Headers) => (headers.get('set-cookie') ?? '').split(';')[0] ?? '';

describe('sign-up and log-in', () => {
  test('a new account can log in and never sees its password hash', async () => {
    const created = await signup({
      email: 'asha@test.example',
      password: 'pass word 1',
      name: 'Asha',
    });
    expect(created.status).toBe(201);
    expect(created.body.user).toEqual({
      id: expect.any(String),
      email: 'asha@test.example',
      name: 'Asha',
      role: 'fan',
    });
    const back = await login('asha@test.example', 'pass word 1');
    expect(back.status).toBe(200);
    expect(back.body.token).not.toBe(created.body.token);
    expect(JSON.stringify([created.body, back.body])).not.toMatch(/hash|argon|pass word/i);
  });

  test('emails are unique whatever their case, even when two sign-ups race', async () => {
    const attempts = ['Dup@Test.example', 'dup@test.example ', 'DUP@TEST.EXAMPLE'].map((email) =>
      signup({ email, password: 'pass word 1', name: 'Dup' }),
    );
    const statuses = (await Promise.all(attempts)).map((reply) => reply.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    expect((await login('DUP@test.example', 'pass word 1')).status).toBe(200);
  });

  test('a wrong password and an unknown email look the same', async () => {
    await signup({ email: 'known@test.example', password: 'pass word 1', name: 'Known' });
    const wrong = await login('known@test.example', 'pass word 2');
    const unknown = await login('nobody@test.example', 'pass word 1');
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual(unknown.body);
  });

  test.each([
    ['a bad email', { email: 'nope', password: 'pass word 1', name: 'A' }],
    ['a short password', { email: 'a@test.example', password: 'short', name: 'A' }],
    ['a blank name', { email: 'a@test.example', password: 'pass word 1', name: '   ' }],
    ['a missing field', { email: 'a@test.example', password: 'pass word 1' }],
    ['no body', undefined],
  ])('%s is a 400', async (_, body) => {
    const reply = await signup(body);
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('INVALID_INPUT');
  });

  test('passwords are stored with Argon2id and tokens only as digests', async () => {
    const { token, user } = await newFan(server.base);
    const stored = await server.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [user.id],
    );
    expect(stored.rows[0]?.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    const sessions = await server.pool.query('SELECT s::text AS row FROM sessions s');
    expect(JSON.stringify(sessions.rows)).not.toContain(token);
  });

  test('guessing one account is cut off without locking it for anyone else', async () => {
    await signup({ email: 'target@test.example', password: 'pass word 1', name: 'Target' });
    const guesses = [];
    for (let i = 0; i < 16; i += 1)
      guesses.push((await login('target@test.example', `guess ${i}`)).status);
    expect(guesses.slice(0, 15).every((status) => status === 401)).toBe(true);
    const refused = await login('target@test.example', 'guess again');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await login('asha@test.example', 'pass word 1')).status).toBe(200);
  });
});

describe('roles', () => {
  test('nobody can sign up as an admin', async () => {
    const forged = await signup({
      email: 'forger@test.example',
      password: 'pass word 1',
      name: 'Forger',
      role: 'admin',
    });
    expect(forged.body.user.role).toBe('fan');
    expect((await simulate(forged.body.token)).status).toBe(403);
  });

  test('simulate is 401 without a login, 403 for a fan and 200 for an admin', async () => {
    const fan = await newFan(server.base);
    expect((await simulate()).status).toBe(401);
    expect((await simulate('not-a-token')).status).toBe(401);
    expect((await simulate(fan.token)).status).toBe(403);
    await createUser(
      server.pool,
      { email: 'admin@test.example', password: 'pass word 1', name: 'Admin' },
      'admin',
    );
    const admin = (await login('admin@test.example', 'pass word 1')).body;
    const first = await simulate(admin.token);
    const second = await simulate(admin.token);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.ball.seq).toBe(first.body.ball.seq + 1);
  });

  test('an admin can step through an innings, but cannot run the match away', async () => {
    const email = 'reviewer@test.example';
    await createUser(server.pool, { email, password: 'pass word 1', name: 'Reviewer' }, 'admin');
    const { token } = (await login(email, 'pass word 1')).body;
    const statuses: number[] = [];
    // One more than the limit in each of two windows, in case the clock moves into the next one.
    for (let step = 0; step < 241 && statuses.at(-1) !== 429; step += 1) {
      statuses.push((await simulate(token)).status);
    }
    expect(statuses.slice(0, 120)).toEqual(Array(120).fill(200));
    expect(statuses.at(-1)).toBe(429);
  });

  test('a demoted admin loses the role at once', async () => {
    const user = await createUser(
      server.pool,
      { email: 'former@test.example', password: 'pass word 1', name: 'Former' },
      'admin',
    );
    const { token } = (await login('former@test.example', 'pass word 1')).body;
    expect((await simulate(token)).status).toBe(200);
    await server.pool.query(`UPDATE users SET role = 'fan' WHERE id = $1`, [user.id]);
    expect((await simulate(token)).status).toBe(403);
  });
});

describe('sessions', () => {
  test('an expired token stops working', async () => {
    const { token, user } = await newFan(server.base);
    expect((await myPicks(token)).status).toBe(200);
    await server.pool.query(
      `UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`,
      [user.id],
    );
    expect((await myPicks(token)).status).toBe(401);
  });

  test('logging out revokes both the token and the cookie', async () => {
    const created = await signup({
      email: 'leaver@test.example',
      password: 'pass word 1',
      name: 'L',
    });
    const cookie = cookieOf(created.headers);
    const { token } = created.body;
    const out = await call(server.base, 'POST', '/api/auth/logout', { token, headers: { cookie } });
    expect(out.status).toBe(204);
    expect((await myPicks(token)).status).toBe(401);
    const refresh = await call(server.base, 'POST', '/api/auth/refresh', { headers: { cookie } });
    expect(refresh.status).toBe(401);
  });

  test('a reload gets a new token from an HttpOnly cookie that no other site can send', async () => {
    const created = await signup({
      email: 'reload@test.example',
      password: 'pass word 1',
      name: 'R',
    });
    expect(created.headers.get('set-cookie')).toMatch(/HttpOnly/);
    expect(created.headers.get('set-cookie')).toMatch(/SameSite=Strict/);
    expect(created.headers.get('set-cookie')).toMatch(/Path=\/api\/auth/);
    const cookie = cookieOf(created.headers);
    const renewed = await call<AuthResponse>(server.base, 'POST', '/api/auth/refresh', {
      headers: { cookie },
    });
    expect(renewed.body.user).toEqual(created.body.user);
    expect((await myPicks(renewed.body.token)).status).toBe(200);
    // The cookie renews a session. It is not itself a bearer token.
    expect((await myPicks(cookie.split('=')[1])).status).toBe(401);
  });
});
