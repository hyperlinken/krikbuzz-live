import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { OnDemand } from '../../apps/server/src/on-demand.ts';

/** Records every start and close, and fails if two ever overlap. */
function setup(options: { closeMs?: number } = {}) {
  const log: string[] = [];
  let open = 0;
  let failNext = false;
  const app = new OnDemand(async () => {
    if (failNext) {
      failNext = false;
      throw new Error('no database');
    }
    open += 1;
    expect(open).toBe(1);
    log.push('start');
    return {
      close: async () => {
        await new Promise((resolve) => setTimeout(resolve, options.closeMs ?? 0));
        open -= 1;
        log.push('close');
      },
    };
  }, 1000);
  const settledState = (promise: Promise<void>) => {
    const state = { done: false };
    promise.then(() => {
      state.done = true;
    });
    return state;
  };
  return {
    app,
    log,
    settledState,
    failOnce: () => {
      failNext = true;
    },
  };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('running only while in use', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('starts once for a crowd and closes after the last one', async () => {
    const { app, log, settledState } = setup({ closeMs: 200 });
    const crowd = Array.from({ length: 50 }, () => app.enter());
    await Promise.all(crowd.map((use) => use.ready));
    const last = crowd.pop();
    for (const use of crowd) use.leave();
    await Promise.all(crowd.map((use) => use.settled));
    await pass(5000);
    expect(log).toEqual(['start']);

    const state = settledState(last?.settled as Promise<void>);
    last?.leave();
    last?.leave();
    await pass(1100);
    // The host has to stay awake until the close has finished, not only until it has begun.
    expect(log).toEqual(['start']);
    expect(state.done).toBe(false);
    await pass(200);
    expect(log).toEqual(['start', 'close']);
    expect(state.done).toBe(true);
  });

  test('someone who comes back in time finds everything still running', async () => {
    const { app, log, settledState } = setup();
    const first = app.enter();
    await first.ready;
    const state = settledState(first.settled);
    first.leave();
    await pass(900);
    const second = app.enter();
    await pass(5000);
    expect(state.done).toBe(true);
    expect(log).toEqual(['start']);
    second.leave();
    await pass(1100);
    expect(log).toEqual(['start', 'close']);
  });

  test('someone who arrives during the close waits for it, then starts afresh', async () => {
    const { app, log } = setup({ closeMs: 500 });
    const first = app.enter();
    await first.ready;
    first.leave();
    await pass(1200);
    const second = app.enter();
    await pass(1000);
    await second.ready;
    expect(log).toEqual(['start', 'close', 'start']);
  });

  test('a failed start is reported to those waiting and tried again for the next one', async () => {
    const { app, log, failOnce } = setup();
    failOnce();
    const first = app.enter();
    await expect(first.ready).rejects.toThrow('no database');
    const second = app.enter();
    await second.ready;
    expect(log).toEqual(['start']);
    first.leave();
    second.leave();
    await pass(1100);
    expect(log).toEqual(['start', 'close']);
  });
});
