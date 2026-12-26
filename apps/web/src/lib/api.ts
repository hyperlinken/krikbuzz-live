import type { AuthResponse, ErrorCode, ErrorResponse } from '@krikbuzz/contracts';

export const MATCH_ID = 'demo';

/** A refusal or failure, worded for the fan. `OFFLINE` means the server was never reached. */
export class ApiFailure extends Error {
  readonly code: ErrorCode | 'OFFLINE';
  readonly retryAfter: number | null;

  constructor(code: ErrorCode | 'OFFLINE', message: string, retryAfter: number | null = null) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Held in memory only, so a script injected later could not read it from storage. */
let token: string | null = null;
let onSignedOut = () => {};

export const setToken = (value: string | null) => {
  token = value;
};
export const whenSignedOut = (callback: () => void) => {
  onSignedOut = callback;
};

const TIMEOUT_MS = 12_000;

async function send(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  try {
    return await fetch(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiFailure('OFFLINE', 'We could not reach the match. Check your connection.');
  }
}

async function toFailure(response: Response): Promise<ApiFailure> {
  const body = (await response.json().catch(() => null)) as ErrorResponse | null;
  const { code, message } = body?.error ?? { code: 'INTERNAL', message: 'Something went wrong.' };
  const retryAfter = Number(response.headers.get('retry-after'));
  return new ApiFailure(code as ErrorCode, message, retryAfter > 0 ? retryAfter : null);
}

/** Trades the HttpOnly cookie for a new token. Returns null when the fan has to sign in again. */
export async function renewSession(): Promise<AuthResponse | null> {
  const response = await send('POST', '/api/auth/refresh');
  if (!response.ok) return null;
  const session = (await response.json()) as AuthResponse;
  setToken(session.token);
  return session;
}

export async function request(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<Response> {
  let response = await send(method, path, body, headers);
  if (response.status === 401 && token) {
    // The token ran out while the page was open. Renew it once and repeat the request.
    setToken(null);
    if (await renewSession()) response = await send(method, path, body, headers);
    else onSignedOut();
  }
  if (!response.ok) throw await toFailure(response);
  return response;
}

export const getJson = async <T>(path: string): Promise<T> =>
  (await request('GET', path)).json() as Promise<T>;

export const postJson = async <T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> => {
  const response = await request('POST', path, body, headers);
  return (response.status === 204 ? undefined : await response.json()) as T;
};

export const matchPath = (path: string) => `/api/matches/${MATCH_ID}${path}`;

export const messageOf = (error: unknown): string =>
  error instanceof ApiFailure ? error.message : 'Something went wrong. Please try again.';
