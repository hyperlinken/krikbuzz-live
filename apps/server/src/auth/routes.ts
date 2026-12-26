import type { AuthResponse } from '@krikbuzz/contracts';
import { loginBody, signupBody } from '@krikbuzz/contracts/schemas';
import type { CookieOptions, Request, Response } from 'express';
import { Router } from 'express';
import type { Pool } from '../db/pool.ts';
import { ApiError, parse } from '../http/errors.ts';
import type { Limit } from '../http/limits.ts';
import { enforceLimit } from '../http/limits.ts';
import type { SignedIn } from './accounts.ts';
import { login, renew, revoke, signup } from './accounts.ts';
import { bearerToken } from './guard.ts';

const COOKIE = 'kb_session';
const TOO_MANY = 'Too many attempts. Please wait a few minutes.';
// Generous per address, because a whole hostel or office can share one.
const SIGNUPS: Limit = { action: 'signup', max: 120, windowSeconds: 600, message: TOO_MANY };
const LOGINS: Limit = { action: 'login', max: 150, windowSeconds: 300, message: TOO_MANY };
const GUESSES: Limit = { action: 'guess', max: 15, windowSeconds: 300, message: TOO_MANY };

function readCookie(request: Request): string | null {
  for (const pair of (request.get('cookie') ?? '').split(';')) {
    const [name, value] = pair.trim().split('=');
    if (name === COOKIE && value) return value;
  }
  return null;
}

export function authRoutes(pool: Pool, secureCookies: boolean): Router {
  const router = Router();
  const cookie: CookieOptions = {
    httpOnly: true,
    secure: secureCookies,
    sameSite: 'strict',
    path: '/api/auth',
  };
  const welcome = (response: Response, status: number, session: SignedIn) => {
    response.cookie(COOKIE, session.refreshToken, { ...cookie, maxAge: 30 * 24 * 3600 * 1000 });
    const body: AuthResponse = { token: session.token, user: session.user };
    response.status(status).json(body);
  };

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/signup', async (request, response) => {
    const input = parse(signupBody, request.body);
    await enforceLimit(pool, SIGNUPS, request.ip ?? '');
    welcome(response, 201, await signup(pool, input));
  });

  router.post('/login', async (request, response) => {
    const input = parse(loginBody, request.body);
    await enforceLimit(pool, LOGINS, request.ip ?? '');
    // Keyed by account and address together, so nobody can lock a stranger out.
    await enforceLimit(pool, GUESSES, `${request.ip} ${input.email}`);
    welcome(response, 200, await login(pool, input));
  });

  router.post('/refresh', async (request, response) => {
    const token = readCookie(request);
    const session = token ? await renew(pool, token) : null;
    if (!session) {
      response.clearCookie(COOKIE, cookie);
      throw new ApiError('UNAUTHENTICATED', 'Sign in to continue.');
    }
    const body: AuthResponse = session;
    response.json(body);
  });

  router.post('/logout', async (request, response) => {
    const tokens = [bearerToken(request), readCookie(request)].filter((token) => token !== null);
    if (tokens.length > 0) await revoke(pool, tokens);
    response.clearCookie(COOKIE, cookie).status(204).end();
  });

  return router;
}
