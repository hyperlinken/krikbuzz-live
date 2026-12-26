import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { MatchListItem, ServerEvent, StoredBall } from '@krikbuzz/contracts';
import { WebSocket } from 'ws';

/** Shared parts of the probes. They use nothing but the public address of a running server. */

export function readOptions(defaults: Record<string, string>): Record<string, string> {
  const { values } = parseArgs({
    options: Object.fromEntries(
      Object.entries(defaults).map(([name, value]) => [name, { type: 'string', default: value }]),
    ),
  });
  return values as Record<string, string>;
}

export async function getJson<T>(base: string, pathname: string): Promise<T> {
  const response = await fetch(new URL(pathname, base));
  if (!response.ok) throw new Error(`${pathname} returned ${response.status}`);
  return (await response.json()) as T;
}

export async function readHead(base: string, matchId: string): Promise<number> {
  const { matches } = await getJson<{ matches: MatchListItem[] }>(base, '/api/matches');
  const match = matches.find((entry) => entry.id === matchId);
  if (!match) throw new Error(`There is no match called ${matchId}`);
  return match.lastSeq;
}

export const readBalls = async (base: string, matchId: string, since: number) =>
  (await getJson<{ balls: StoredBall[] }>(base, `/api/matches/${matchId}/balls?since=${since}`))
    .balls;

/** Local wall-clock milliseconds that never step backwards during a run. */
export const now = () => performance.timeOrigin + performance.now();

export interface ClockEstimate {
  /** Add this to a local time to get the server's time. */
  offsetMs: number;
  /** The true offset is within this of the estimate: half the best round trip. */
  uncertaintyMs: number;
}

/** Compares clocks with the server. The fastest of several round trips gives the best estimate. */
export async function calibrateClock(base: string): Promise<ClockEstimate> {
  let best: ClockEstimate = { offsetMs: 0, uncertaintyMs: Number.POSITIVE_INFINITY };
  for (let i = 0; i < 20; i += 1) {
    const sent = now();
    const { now: serverTime } = await getJson<{ now: string }>(base, '/api/time');
    const received = now();
    const uncertaintyMs = (received - sent) / 2;
    if (uncertaintyMs < best.uncertaintyMs) {
      best = { offsetMs: Date.parse(serverTime) - (sent + received) / 2, uncertaintyMs };
    }
  }
  return best;
}

export interface Listener {
  /** First arrival of each ball, on the local clock. */
  arrivals: Map<number, number>;
  /** Every ball frame in the order it arrived, repeats included. */
  order: number[];
  /** The ball each commentary line belongs to, in the order the lines arrived. */
  lines: number[];
  synced: Promise<void>;
  closedEarly: boolean;
  /** Ends the connection. `hard` drops it without a goodbye, like a phone losing signal. */
  stop: (hard?: boolean) => void;
}

export function openListener(base: string, matchId: string, since: number): Listener {
  const url = new URL('/ws', base.replace(/^http/, 'ws'));
  url.searchParams.set('matchId', matchId);
  url.searchParams.set('since', String(since));
  const socket = new WebSocket(url);
  let stopping = false;
  let markSynced = () => {};
  let fail = (_error: Error) => {};
  const listener: Listener = {
    arrivals: new Map(),
    order: [],
    lines: [],
    synced: new Promise((resolve, reject) => {
      markSynced = resolve;
      fail = reject;
    }),
    closedEarly: false,
    stop: (hard = false) => {
      stopping = true;
      if (hard) socket.terminate();
      else socket.close();
    },
  };
  listener.synced.catch(() => {});
  socket.on('message', (data) => {
    const at = now();
    const event = JSON.parse(String(data)) as ServerEvent;
    if (event.type === 'sync') markSynced();
    if (event.type === 'commentary') listener.lines.push(event.ballSeq);
    if (event.type !== 'ball') return;
    listener.order.push(event.seq);
    if (!listener.arrivals.has(event.seq)) listener.arrivals.set(event.seq, at);
  });
  socket.on('error', fail);
  socket.on('close', (code) => {
    if (!stopping) listener.closedEarly = true;
    fail(new Error(`socket closed with ${code}`));
  });
  return listener;
}

interface Diagnostics {
  memoryMb: number;
  eventLoopDelayMs: { p50: number; p99: number; max: number };
  connections: { open: number; waiting: number };
  sockets: { sockets: number; bufferedBytes: number };
}

/** The server's own figures, or null when they cannot be read. Only an admin may see them. */
export async function readDiagnostics(base: string, token: string): Promise<Diagnostics | null> {
  const response = await fetch(new URL('/api/admin/diagnostics', base), {
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => null);
  return response?.ok ? ((await response.json()) as Diagnostics) : null;
}

const SAMPLE_EVERY_MS = 5000;

/** Samples the server's own figures during a run. Without an admin token it reports nothing. */
export function watchServer(base: string, token: string | undefined) {
  const samples: Diagnostics[] = [];
  let failed = 0;
  const sample = async () => {
    const diagnostics = token ? await readDiagnostics(base, token) : null;
    if (diagnostics) samples.push(diagnostics);
    else failed += 1;
  };
  const first = token ? sample() : null;
  const timer = token ? setInterval(sample, SAMPLE_EVERY_MS) : undefined;
  const most = (read: (entry: Diagnostics) => number) => Math.max(...samples.map(read));
  return {
    async finish() {
      if (!token) return 'not recorded: ADMIN_TOKEN was not set';
      clearInterval(timer);
      await first;
      await sample();
      const [start, end] = [samples[0], samples.at(-1)];
      if (!start || !end) return 'not recorded: the server refused every sample';
      return {
        samples: samples.length,
        failedSamples: failed,
        memoryMb: { start: start.memoryMb, end: end.memoryMb, max: most((s) => s.memoryMb) },
        eventLoopDelayMs: end.eventLoopDelayMs,
        mostSockets: most((s) => s.sockets.sockets),
        mostBufferedBytes: most((s) => s.sockets.bufferedBytes),
        mostDatabaseConnections: most((s) => s.connections.open),
        mostWaitingForDatabase: most((s) => s.connections.waiting),
      };
    },
  };
}

export function percentile(sorted: number[], p: number): number {
  return (
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN
  );
}

export const round = (ms: number) => Math.round(ms * 10) / 10;

export const range = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);

/** What was tested, from where. The machine is described but not named. */
export function describeRun(base: string) {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  let commit = 'unknown';
  let modified = false;
  try {
    commit = git('rev-parse', '--short', 'HEAD');
    // Notes and saved reports do not change what is being tested.
    modified = git('status', '--porcelain', '--', '.', ':!docs', ':!*.md') !== '';
  } catch {}
  const { hostname } = new URL(base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return {
    target: base,
    scope: local ? 'this machine only, no public network in between' : 'over the public network',
    commit,
    modifiedSinceCommit: modified,
    runner: { platform: process.platform, node: process.version },
  };
}

export function saveText(file: string, text: string): void {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, text);
  console.log(`Saved ${file}`);
}

export const saveReport = (file: string, report: unknown) =>
  saveText(file, `${JSON.stringify(report, null, 2)}\n`);
