import { createClient } from 'redis';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { Bus } from '../../apps/server/src/realtime/bus.ts';
import { createRedisBus } from '../../apps/server/src/realtime/bus.ts';
import type { RedisLike } from '../../scripts/lib/redis-stand-in.ts';
import { startRedisStandIn, startSwitch } from '../../scripts/lib/redis-stand-in.ts';
import { silent } from '../helpers/database.ts';

// G1: the bus carries hints between replicas and shrugs off an outage. CI sets TEST_REDIS_URL.

const CHANNEL = 'krikbuzz:hints';
const onHint = vi.fn();
const onReconnect = vi.fn();
let redis: RedisLike;
let line: Awaited<ReturnType<typeof startSwitch>>;
let bus: Bus;
let otherReplica: ReturnType<typeof createClient>;

beforeAll(async () => {
  const url = process.env.TEST_REDIS_URL;
  redis = url ? { url, close: async () => {} } : await startRedisStandIn();
  line = await startSwitch(redis.url);
  bus = await createRedisBus({ url: line.url, log: silent, onHint, onReconnect });
  otherReplica = createClient({ url: redis.url });
  await otherReplica.connect();
});
afterAll(async () => {
  await bus.close();
  otherReplica.destroy();
  await line.cut();
  await redis.close();
});

const say = (message: string) => otherReplica.publish(CHANNEL, message);
const hintFrom = (from: string, seq: number) => JSON.stringify({ matchId: 'demo', seq, from });

test('a hint from another replica arrives, and our own does not come back', async () => {
  expect(bus.status()).toBe('up');
  bus.publish({ matchId: 'demo', seq: 6 });
  await say('not json');
  await say(hintFrom('another', 7));
  await expect.poll(() => onHint.mock.calls).toEqual([[{ matchId: 'demo', seq: 7 }]]);
});

test('an outage is survived, and the hub is told to look for what it missed', async () => {
  onHint.mockClear();
  onReconnect.mockClear();
  await line.cut();
  await expect.poll(() => bus.status()).toBe('down');
  expect(() => bus.publish({ matchId: 'demo', seq: 8 })).not.toThrow();
  await line.restore();
  await expect.poll(() => bus.status()).toBe('up');
  expect(onReconnect).toHaveBeenCalled();
  const heard = async () => {
    await say(hintFrom('another', 9));
    return onHint.mock.calls.length;
  };
  await expect.poll(heard).toBeGreaterThan(0);
});

test('a replica starts without waiting for a Redis that is not there', async () => {
  const started = Date.now();
  const alone = await createRedisBus({
    url: 'redis://127.0.0.1:1',
    log: silent,
    onHint,
    onReconnect,
  });
  expect(Date.now() - started).toBeLessThan(5000);
  expect(alone.status()).toBe('down');
  await alone.close();
});
