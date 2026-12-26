import { once } from 'node:events';
import type { AuthResponse, BallEvent, ErrorResponse, ServerEvent } from '@krikbuzz/contracts';
import { WebSocket } from 'ws';

/** A plain HTTP and WebSocket client, with nothing in it that an outside test would not have. */

export interface Reply<T> {
  status: number;
  headers: Headers;
  body: T & ErrorResponse;
}

export interface CallOptions {
  token?: string | undefined;
  body?: unknown;
  headers?: Record<string, string>;
}

export async function call<T = unknown>(
  base: string,
  method: 'GET' | 'POST',
  path: string,
  { token, body, headers }: CallOptions = {},
): Promise<Reply<T>> {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text ? JSON.parse(text) : undefined,
  };
}

let fans = 0;

/** Signs up a new fan with a unique address. */
export async function newFan(base: string, name = 'Test fan'): Promise<AuthResponse> {
  fans += 1;
  const email = `fan-${process.pid}-${Date.now()}-${fans}@test.example`;
  const reply = await call<AuthResponse>(base, 'POST', '/api/auth/signup', {
    body: { email, password: 'correct horse', name },
  });
  if (reply.status !== 201) throw new Error(`signup failed: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

export interface Fan {
  socket: WebSocket;
  /** Every message so far, in arrival order. */
  events: ServerEvent[];
  balls: () => BallEvent[];
  seqs: () => number[];
  /** Resolves once the messages so far satisfy the check. */
  until: (check: () => boolean, timeoutMs?: number) => Promise<void>;
  untilSeq: (seq: number) => Promise<void>;
  closed: Promise<{ code: number }>;
  close: () => Promise<void>;
}

/** Opens a raw socket and starts recording before the server can send anything. */
export function listen(base: string, matchId: string, since?: number): Fan {
  const url = new URL('/ws', base.replace(/^http/, 'ws'));
  url.searchParams.set('matchId', matchId);
  if (since !== undefined) url.searchParams.set('since', String(since));
  const socket = new WebSocket(url);
  const events: ServerEvent[] = [];
  const checks = new Set<() => void>();
  socket.on('message', (data) => {
    events.push(JSON.parse(String(data)) as ServerEvent);
    for (const check of checks) check();
  });
  socket.on('error', () => {});
  const closed = once(socket, 'close').then(([code]) => ({ code: Number(code) }));
  const balls = () => events.filter((event) => event.type === 'ball');
  const until = (check: () => boolean, timeoutMs = 8000) =>
    new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        checks.delete(run);
        if (error) reject(error);
        else resolve();
      };
      const run = () => {
        if (check()) finish();
      };
      const timer = setTimeout(
        () => finish(new Error(`gave up waiting after ${events.length} messages`)),
        timeoutMs,
      );
      checks.add(run);
      run();
    });
  return {
    socket,
    events,
    balls,
    seqs: () => balls().map((ball) => ball.seq),
    until,
    untilSeq: (seq) => until(() => balls().some((ball) => ball.seq === seq)),
    closed,
    close: async () => {
      socket.close();
      await closed;
    },
  };
}

/** The HTTP status of a refused upgrade. */
export async function refusedUpgrade(
  base: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<number> {
  const socket = new WebSocket(new URL(path, base.replace(/^http/, 'ws')), { headers });
  socket.on('error', () => {});
  const outcome = await Promise.race([
    once(socket, 'unexpected-response').then(([, response]) => Number(response.statusCode)),
    once(socket, 'open').then(() => 101),
  ]);
  socket.terminate();
  return outcome;
}
