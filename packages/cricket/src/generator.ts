import type { Outcome } from './engine.ts';

/** Outcome weights out of 100. No-balls then choose 0, 1 or 4 off the bat. */
export const OUTCOME_WEIGHTS: ReadonlyArray<{ weight: number; outcome: Outcome }> = [
  { weight: 29, outcome: { kind: 'legal', batRuns: 0 } },
  { weight: 32, outcome: { kind: 'legal', batRuns: 1 } },
  { weight: 10, outcome: { kind: 'legal', batRuns: 2 } },
  { weight: 1, outcome: { kind: 'legal', batRuns: 3 } },
  { weight: 13, outcome: { kind: 'legal', batRuns: 4 } },
  { weight: 6, outcome: { kind: 'legal', batRuns: 6 } },
  { weight: 4, outcome: { kind: 'bowled', batRuns: 0 } },
  { weight: 3, outcome: { kind: 'wide', batRuns: 0 } },
  { weight: 2, outcome: { kind: 'no_ball', batRuns: 0 } },
];

const NO_BALL_RUNS = [0, 1, 4] as const;

/** Four 32-bit words. Stored as text on the match row so a restart continues the stream. */
export type GeneratorState = readonly [number, number, number, number];

/** sfc32: small, fast, and 128 bits of state so past balls do not reveal the next one. */
function step([a, b, c, d]: GeneratorState): { value: number; state: GeneratorState } {
  const sum = (((a + b) | 0) + d) | 0;
  const rotated = (c << 21) | (c >>> 11);
  return {
    value: (sum >>> 0) / 0x1_0000_0000,
    state: [b ^ (b >>> 9), (c + (c << 3)) | 0, (rotated + sum) | 0, (d + 1) | 0],
  };
}

export function seedGenerator(words: ArrayLike<number>): GeneratorState {
  let state: GeneratorState = [
    (words[0] ?? 0) | 0,
    (words[1] ?? 0) | 0,
    (words[2] ?? 0) | 0,
    (words[3] ?? 1) | 0,
  ];
  // Weak seeds need a few rounds before the output is well mixed.
  for (let round = 0; round < 12; round += 1) state = step(state).state;
  return state;
}

export const encodeGenerator = (state: GeneratorState): string => state.join(',');

export function decodeGenerator(text: string): GeneratorState {
  const words = text.split(',').map(Number);
  if (words.length !== 4 || words.some((word) => !Number.isInteger(word))) {
    throw new Error('Corrupt generator state');
  }
  return words as unknown as GeneratorState;
}

export function nextOutcome(
  state: GeneratorState,
  freeHit: boolean,
): { outcome: Outcome; state: GeneratorState } {
  const first = step(state);
  let roll = first.value * 100;
  let picked: Outcome = { kind: 'legal', batRuns: 0 };
  for (const { weight, outcome } of OUTCOME_WEIGHTS) {
    if (roll < weight) {
      picked = outcome;
      break;
    }
    roll -= weight;
  }
  if (picked.kind === 'no_ball') {
    const second = step(first.state);
    const batRuns = NO_BALL_RUNS[Math.floor(second.value * NO_BALL_RUNS.length)] ?? 0;
    return { outcome: { kind: 'no_ball', batRuns }, state: second.state };
  }
  if (picked.kind === 'bowled' && freeHit) picked = { kind: 'legal', batRuns: 0 };
  return { outcome: picked, state: first.state };
}
