import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Model, Prompt } from '../../apps/server/src/ai/model.ts';
import { createModel } from '../../apps/server/src/ai/model.ts';
import { loadConfig } from '../../apps/server/src/config.ts';
import type { StubProvider, StubReply } from '../helpers/provider.ts';
import { startStubProvider } from '../helpers/provider.ts';

// Two models in a row: free plans count quota per model, so the second keeps chat and Ask open.

const prompt: Prompt = {
  task: 'ask',
  instructions: 'Reply in JSON.',
  input: '{"question":"score?"}',
  schema: { type: 'object' },
  temperature: 0,
};
let provider: StubProvider;
let model: Model | null;
beforeAll(async () => {
  provider = await startStubProvider();
  model = createModel(
    loadConfig({
      DATABASE_URL: 'unused',
      AI_PROVIDER: 'custom',
      AI_BASE_URL: provider.url,
      AI_API_KEY: 'k',
      AI_MODEL: 'first, second',
    }),
  );
});
afterAll(() => provider.close());
beforeEach(() => {
  provider.calls.length = 0;
});

const asked = () => provider.calls.map((call) => call.model);
const answerFirstWith = (reply: StubReply) =>
  provider.answer('ask', (call) => (call.model === 'first' ? reply : { json: { ok: true } }));

test('the second model is only asked when the first one cannot reply', async () => {
  answerFirstWith({ json: { ok: true } });
  expect(await model?.complete({ ...prompt, timeoutMs: 1000 })).toMatchObject({ model: 'first' });
  expect(asked()).toEqual(['first']);
});

test.each<[string, StubReply]>([
  ['is out of quota', { status: 429 }],
  ['is down', { status: 503 }],
  ['does not return JSON', { content: 'sorry, what?' }],
])('the second model answers when the first %s', async (_, reply) => {
  answerFirstWith(reply);
  expect(await model?.complete({ ...prompt, timeoutMs: 1000 })).toMatchObject({
    model: 'second',
    json: { ok: true },
  });
  expect(asked()).toEqual(['first', 'second']);
});

test('a model that declines the content is not overruled by another one', async () => {
  answerFirstWith({ finishReason: 'content_filter' });
  await expect(model?.complete({ ...prompt, timeoutMs: 1000 })).rejects.toMatchObject({
    reason: 'filtered',
  });
  expect(asked()).toEqual(['first']);
});

test('the time limit covers both models together', async () => {
  answerFirstWith('hang');
  const started = Date.now();
  await expect(model?.complete({ ...prompt, timeoutMs: 300 })).rejects.toMatchObject({
    reason: 'timeout',
  });
  expect(Date.now() - started).toBeLessThan(700);
  expect(asked()).toEqual(['first']);
});
