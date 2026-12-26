import { once } from 'node:events';
import type { AddressInfo, Server, Socket } from 'node:net';
import { connect, createServer } from 'node:net';

const CRLF = '\r\n';
const bulk = (value: string) => `$${Buffer.byteLength(value)}${CRLF}${value}${CRLF}`;

/** Reads whole commands, sent as arrays of strings, off the front of a buffer. */
function takeCommands(buffer: Buffer): { commands: string[][]; rest: Buffer } {
  const commands: string[][] = [];
  let start = 0;
  while (start < buffer.length) {
    let at = start;
    const line = () => {
      const end = buffer.indexOf(CRLF, at);
      if (end === -1) return null;
      const text = buffer.toString('utf8', at, end);
      at = end + 2;
      return text;
    };
    const head = line();
    if (head === null) break;
    const size = Number(head.slice(1));
    const parts: string[] = [];
    while (parts.length < size) {
      const length = line();
      if (length === null) break;
      const end = at + Number(length.slice(1));
      if (buffer.length < end + 2) break;
      parts.push(buffer.toString('utf8', at, end));
      at = end + 2;
    }
    if (parts.length < size) break;
    commands.push(parts);
    start = at;
  }
  return { commands, rest: buffer.subarray(start) };
}

async function stop(server: Server, sockets: Set<Socket>): Promise<void> {
  for (const socket of sockets) socket.destroy();
  if (!server.listening) return;
  server.close();
  await once(server, 'close');
}

export interface RedisLike {
  url: string;
  close: () => Promise<void>;
}

/**
 * Just enough of Redis to carry Pub/Sub for the real client library, on machines without one.
 * CI runs the same tests against a real Redis.
 */
export async function startRedisStandIn(): Promise<RedisLike> {
  const subscribers = new Map<string, Set<Socket>>();
  const sockets = new Set<Socket>();
  const push = (...parts: string[]) => `>${parts.length}${CRLF}${parts.join('')}`;

  const answer = (socket: Socket, [name = '', ...args]: string[]): string => {
    const [channel = '', message = ''] = args;
    switch (name.toUpperCase()) {
      case 'HELLO':
        return `%2${CRLF}${bulk('server')}${bulk('redis')}${bulk('proto')}:3${CRLF}`;
      case 'PING':
        return `+PONG${CRLF}`;
      case 'SUBSCRIBE':
        subscribers.set(channel, (subscribers.get(channel) ?? new Set()).add(socket));
        return push(bulk('subscribe'), bulk(channel), `:1${CRLF}`);
      case 'PUBLISH': {
        const listeners = [...(subscribers.get(channel) ?? [])].filter((peer) => !peer.destroyed);
        for (const peer of listeners) {
          peer.write(push(bulk('message'), bulk(channel), bulk(message)));
        }
        return `:${listeners.length}${CRLF}`;
      }
      default:
        return `+OK${CRLF}`;
    }
  };

  const server = createServer((socket) => {
    sockets.add(socket);
    let waiting = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (data) => {
      const { commands, rest } = takeCommands(Buffer.concat([waiting, data]));
      waiting = Buffer.from(rest);
      for (const command of commands) socket.write(answer(socket, command));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { url: `redis://127.0.0.1:${port}`, close: () => stop(server, sockets) };
}

/** Sits between the replicas and Redis, so a test can cause an outage and end it. */
export async function startSwitch(target: string) {
  const { hostname, port } = new URL(target);
  const sockets = new Set<Socket>();
  const server = createServer((near) => {
    const far = connect(Number(port || 6379), hostname);
    const join = (from: Socket, to: Socket) => {
      sockets.add(from);
      from.on('error', () => {});
      from.on('close', () => to.destroy());
      from.pipe(to);
    };
    join(near, far);
    join(far, near);
  });
  const listen = async (on: number) => {
    server.listen(on, '127.0.0.1');
    await once(server, 'listening');
    return (server.address() as AddressInfo).port;
  };
  const own = await listen(0);
  return {
    url: `redis://127.0.0.1:${own}`,
    cut: () => stop(server, sockets),
    restore: () => listen(own),
  };
}
