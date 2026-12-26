import { expect, test } from 'vitest';
import { loadConfig } from '../../apps/server/src/config.ts';

const DATABASE_URL = 'postgres://localhost/krikbuzz';

test('every missing setting is named at once', () => {
  const load = () => loadConfig({ NODE_ENV: 'production', AI_PROVIDER: 'groq', AI_MODEL: '' });
  for (const name of ['DATABASE_URL', 'AI_API_KEY', 'AI_MODEL', 'PUBLIC_ORIGIN']) {
    expect(load).toThrow(new RegExp(`^ {2}${name}: is required`, 'm'));
  }
});

test('a typo in a value is refused instead of quietly using a default', () => {
  expect(() => loadConfig({ DATABASE_URL, SIMULATOR_ENABLED: 'yes' })).toThrow('SIMULATOR_ENABLED');
  expect(() => loadConfig({ DATABASE_URL, BALL_INTERVAL_MS: '5000' })).toThrow('BALL_INTERVAL_MS');
});

test('the address a host provides is used unless one is set', () => {
  const host = { DATABASE_URL, NODE_ENV: 'production', RENDER_EXTERNAL_URL: 'https://a.example' };
  expect(loadConfig(host).PUBLIC_ORIGIN).toBe('https://a.example');
  expect(loadConfig({ ...host, PUBLIC_ORIGIN: 'https://b.example' }).PUBLIC_ORIGIN).toBe(
    'https://b.example',
  );
});

test('a separate worker cannot know whether anyone is watching', () => {
  const env = { DATABASE_URL, AI_COMMENTARY_ALWAYS: 'false' };
  expect(loadConfig(env).AI_COMMENTARY_ALWAYS).toBe(false);
  expect(() => loadConfig({ ...env, WORKER_INLINE: 'false' })).toThrow('AI_COMMENTARY_ALWAYS');
});
