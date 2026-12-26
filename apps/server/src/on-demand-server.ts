import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { Config } from './config.ts';
import type { Logger } from './log.ts';
import { OnDemand } from './on-demand.ts';
import { createReplica } from './server.ts';

export interface OnDemandOptions {
  config: Config;
  log: Logger;
  /** Tells the host that this process may not be frozen until the promise resolves. */
  stayAwake: (promise: Promise<void>) => void;
  /** The match goes on this long after a plain request, so a visitor without a socket sees balls. */
  visitMs: number;
  /** How long a fan who drops has to come back before everything is closed. */
  lingerMs: number;
}

const HEALTH = JSON.stringify({ status: 'ok' });
const UNAVAILABLE = JSON.stringify({
  error: { code: 'UNAVAILABLE', message: 'The match cannot be reached right now. Try again.' },
});

/** The app behind a server that connects to the database, and bowls, only while someone is here. */
export function createOnDemandServer(options: OnDemandOptions): {
  server: Server;
  close: () => Promise<void>;
} {
  const { config, log, stayAwake, visitMs, lingerMs } = options;
  const app = new OnDemand(() => createReplica(config, log), lingerMs);

  const server = createServer((request, response) => {
    // An uptime monitor asks this all day. It must not keep the match running for nobody.
    if (request.method === 'GET' && request.url?.split('?')[0] === '/api/health') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(HEALTH);
      return;
    }
    const use = app.enter();
    stayAwake(use.settled);
    response.once('close', () => setTimeout(use.leave, visitMs));
    use.ready.then(
      (replica) => replica.app(request, response),
      (error: unknown) => {
        log.error({ err: error }, 'could not start');
        response.writeHead(503, { 'content-type': 'application/json' }).end(UNAVAILABLE);
      },
    );
  });

  server.on('upgrade', (request, socket, head) => {
    const use = app.enter();
    stayAwake(use.settled);
    socket.once('close', use.leave);
    socket.on('error', () => socket.destroy());
    use.ready.then(
      (replica) => replica.hub.upgrade(request, socket, head),
      (error: unknown) => {
        log.error({ err: error }, 'could not start');
        socket.end(
          'HTTP/1.1 503 UNAVAILABLE\r\nContent-Type: application/json\r\nConnection: close\r\n' +
            `Content-Length: ${Buffer.byteLength(UNAVAILABLE)}\r\n\r\n${UNAVAILABLE}`,
        );
      },
    );
  });

  return { server, close: () => app.close() };
}
