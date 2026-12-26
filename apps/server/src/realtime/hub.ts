import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { BallEvent, ErrorCode } from '@krikbuzz/contracts';
import { ERROR_STATUS, WS_CLOSE } from '@krikbuzz/contracts';
import { cursor } from '@krikbuzz/contracts/schemas';
import type { WebSocket } from 'ws';
import { WebSocketServer } from 'ws';
import type { Pool } from '../db/pool.ts';
import type { Logger } from '../log.ts';
import type { Bus, Hint } from './bus.ts';
import { localBus } from './bus.ts';
import { Room } from './room.ts';
import { databaseSource, toFrame } from './source.ts';

const HEARTBEAT_MS = 25_000;
/** How long an empty room stays warm, so a lone fan who drops can resume from memory. */
const LINGER_MS = 30_000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface HubOptions {
  pool: Pool;
  log: Logger;
  /** Browser origins allowed to open the socket, besides this host. `*` allows any. */
  allowedOrigins: string[];
  maxConnections: number;
  /** Every socket is asked to reconnect after this long. 0 leaves them open. */
  maxAgeMs: number;
}

/** Owns this replica's sockets. Rooms do the sending. */
export class Hub {
  #options: HubOptions;
  #rooms = new Map<string, Room>();
  #known = new Set<string>();
  #server = new WebSocketServer({
    noServer: true,
    // The feed is one-way. Anything a client sends is ignored, and it may not send much.
    maxPayload: 1024,
    perMessageDeflate: false,
  });
  #alive = new WeakSet<WebSocket>();
  #heartbeat: NodeJS.Timeout;
  #bus: Bus = localBus;
  #closing = false;

  constructor(options: HubOptions) {
    this.#options = options;
    this.#heartbeat = setInterval(() => this.#checkPeers(), HEARTBEAT_MS);
    this.#heartbeat.unref();
  }

  useBus(bus: Bus): void {
    this.#bus = bus;
  }

  /** Takes over upgrade requests from an HTTP server. */
  attach(server: Server): void {
    server.on('upgrade', (request, socket, head) => {
      socket.on('error', () => socket.destroy());
      this.upgrade(request, socket, head);
    });
  }

  /** Turns one upgrade request into a fan, or refuses it. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.#upgrade(request, socket, head).catch((error: unknown) => {
      this.#options.log.error({ err: error }, 'upgrade failed');
      refuse(socket, 'UNAVAILABLE', 'Try again shortly.');
    });
  }

  /** A ball committed by this process. */
  publishBall(ball: BallEvent): void {
    this.#rooms.get(ball.matchId)?.offer(toFrame(ball));
    this.#bus.publish({ matchId: ball.matchId, seq: ball.seq });
  }

  /** Chat, commentary or a summary was committed by this process. */
  publishEvents(matchId: string): void {
    this.#rooms.get(matchId)?.poke();
    this.#bus.publish({ matchId });
  }

  /** A nudge from another replica. */
  receive(hint: Hint): void {
    const room = this.#rooms.get(hint.matchId);
    if (hint.seq === undefined) room?.poke();
    else room?.hint(hint.seq);
  }

  /** Looks for anything missed in every room, for use after the bus reconnects. */
  reconcile(): void {
    for (const room of this.#rooms.values()) room.poke();
  }

  stats() {
    return {
      sockets: this.#server.clients.size,
      rooms: [...this.#rooms.values()].map((room) => ({
        matchId: room.matchId,
        head: room.head,
        fans: room.size,
      })),
      bufferedBytes: [...this.#server.clients].reduce((sum, ws) => sum + ws.bufferedAmount, 0),
      bus: this.#bus.status(),
    };
  }

  async close(): Promise<void> {
    this.#closing = true;
    clearInterval(this.#heartbeat);
    for (const room of this.#rooms.values()) room.close();
    this.#rooms.clear();
    for (const ws of this.#server.clients) ws.close(WS_CLOSE.restarting, 'server restarting');
    await this.#bus.close();
    this.#server.close();
  }

  async #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return refuse(socket, 'NOT_FOUND', 'Sockets live at /ws.');
    if (this.#closing || this.#server.clients.size >= this.#options.maxConnections) {
      return refuse(socket, 'UNAVAILABLE', 'No room for another connection.');
    }
    if (!this.#originAllowed(request)) {
      return refuse(socket, 'FORBIDDEN', 'This origin may not open a socket.');
    }
    const matchId = url.searchParams.get('matchId');
    if (!matchId) return refuse(socket, 'INVALID_INPUT', 'matchId is required.');
    const rawSince = url.searchParams.get('since');
    const since =
      rawSince === null ? { success: true as const, data: null } : cursor.safeParse(rawSince);
    if (!since.success) {
      return refuse(socket, 'INVALID_CURSOR', 'since must be a non-negative integer.');
    }
    if (!(await this.#exists(matchId))) {
      return refuse(socket, 'MATCH_NOT_FOUND', 'There is no match with that id.');
    }
    if (socket.destroyed) return;
    this.#server.handleUpgrade(request, socket, head, (ws) =>
      this.#welcome(ws, matchId, since.data),
    );
  }

  #welcome(ws: WebSocket, matchId: string, since: number | null): void {
    this.#alive.add(ws);
    ws.on('pong', () => this.#alive.add(ws));
    ws.on('error', () => ws.terminate());
    const room = this.#room(matchId);
    const joining = room.join(ws, since);
    const { maxAgeMs } = this.#options;
    const retire = () => ws.close(WS_CLOSE.renew, 'reconnect with your last seq');
    const age = maxAgeMs > 0 ? setTimeout(retire, maxAgeMs) : undefined;
    ws.on('close', () => {
      clearTimeout(age);
      joining.then((subscriber) => room.leave(subscriber)).catch(() => {});
      this.#retireSoon(room);
    });
    joining.catch((error: unknown) => {
      this.#options.log.warn({ err: error, matchId }, 'could not join the room');
      ws.close(WS_CLOSE.retry, 'reconnect with your last seq');
    });
  }

  #room(matchId: string): Room {
    let room = this.#rooms.get(matchId);
    if (!room) {
      const { pool, log } = this.#options;
      room = new Room({ matchId, source: databaseSource(pool, matchId), log });
      this.#rooms.set(matchId, room);
    }
    return room;
  }

  #retireSoon(room: Room): void {
    setTimeout(() => {
      if (room.size > 0 || this.#rooms.get(room.matchId) !== room) return;
      room.close();
      this.#rooms.delete(room.matchId);
    }, LINGER_MS).unref();
  }

  async #exists(matchId: string): Promise<boolean> {
    if (this.#known.has(matchId)) return true;
    const found = await this.#options.pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
    if (found.rowCount) this.#known.add(matchId);
    return Boolean(found.rowCount);
  }

  /** The feed is public and uses no cookies, so scripts without an Origin header are welcome. */
  #originAllowed(request: IncomingMessage): boolean {
    const { origin, host } = request.headers;
    const allowed = this.#options.allowedOrigins;
    if (!origin || allowed.includes('*') || allowed.includes(origin)) return true;
    try {
      const url = new URL(origin);
      return url.host === host || LOOPBACK.has(url.hostname);
    } catch {
      return false;
    }
  }

  /** A peer that has not answered the previous ping is gone, even if TCP has not noticed. */
  #checkPeers(): void {
    for (const ws of this.#server.clients) {
      if (!this.#alive.has(ws)) {
        ws.terminate();
        continue;
      }
      this.#alive.delete(ws);
      ws.ping();
    }
  }
}

function refuse(socket: Duplex, code: ErrorCode, message: string): void {
  const status = ERROR_STATUS[code];
  const body = JSON.stringify({ error: { code, message } });
  socket.end(
    `HTTP/1.1 ${status} ${code}\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}
