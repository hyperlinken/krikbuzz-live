import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from 'redis';
import type { Logger } from '../log.ts';
import { INSTANCE_ID } from '../log.ts';

/** A nudge between replicas. It carries no match data, because every replica reads PostgreSQL. */
export interface Hint {
  matchId: string;
  /** The newest committed ball, when the nudge is about one. */
  seq?: number;
}

export interface Bus {
  publish(hint: Hint): void;
  status(): 'local' | 'up' | 'down';
  close(): Promise<void>;
}

/** One replica needs no bus: the writer and the hub share a process and the poll covers the rest. */
export const localBus: Bus = {
  publish: () => {},
  status: () => 'local',
  close: async () => {},
};

const CHANNEL = 'krikbuzz:hints';
const CONNECT_WAIT_MS = 3000;

export interface RedisBusOptions {
  url: string;
  log: Logger;
  onHint: (hint: Hint) => void;
  /** Runs whenever the subscription comes back, because hints sent meanwhile are gone. */
  onReconnect: () => void;
}

/**
 * Redis Pub/Sub delivers at most once, so it is only ever used to wake the other replicas early.
 * If Redis is down the hub keeps working from its database poll, a quarter of a second behind.
 */
export async function createRedisBus(options: RedisBusOptions): Promise<Bus> {
  const { url, log, onHint, onReconnect } = options;
  const socket = { reconnectStrategy: (tries: number) => Math.min(100 * 2 ** tries, 3000) };
  // Commands must fail at once while disconnected. A queue of stale hints helps nobody.
  const publisher = createClient({ url, socket, disableOfflineQueue: true });
  // A connection that is subscribed cannot publish, so each direction has its own.
  const subscriber = createClient({ url, socket });

  let down = false;
  const noteDown = (error: Error) => {
    if (!down) log.warn({ err: error }, 'redis unavailable, relying on the database poll');
    down = true;
  };
  publisher.on('error', noteDown);
  subscriber.on('error', noteDown);
  subscriber.on('ready', () => {
    if (down) log.info('redis is back');
    down = false;
    onReconnect();
  });

  const listen = async () => {
    await subscriber.connect();
    await subscriber.subscribe(CHANNEL, (message) => {
      try {
        const { from, ...hint } = JSON.parse(message) as Hint & { from: string };
        if (from !== INSTANCE_ID) onHint(hint);
      } catch {
        log.warn('ignored a malformed hint');
      }
    });
  };
  const connected = Promise.all([publisher.connect(), listen()]).catch(noteDown);
  // Subscribe before serving when Redis is up, but never let an outage stop this replica starting.
  await Promise.race([connected, sleep(CONNECT_WAIT_MS, undefined, { ref: false })]);

  return {
    publish: (hint) => {
      publisher.publish(CHANNEL, JSON.stringify({ ...hint, from: INSTANCE_ID })).catch(() => {});
    },
    status: () => (publisher.isReady && subscriber.isReady ? 'up' : 'down'),
    close: async () => {
      publisher.destroy();
      subscriber.destroy();
    },
  };
}
