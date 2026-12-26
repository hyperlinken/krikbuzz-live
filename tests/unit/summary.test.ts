import type { InningsCard, Scorecard } from '@krikbuzz/contracts';
import type { Outcome } from '@krikbuzz/cricket';
import { applyBall } from '@krikbuzz/cricket';
import { describe, expect, test } from 'vitest';
import {
  checkHighlights,
  findHighlights,
  headline,
  plainHighlights,
  summaryPrompt,
} from '../../apps/server/src/ai/summary.ts';
import { ball, playBalls } from '../helpers/fixtures.ts';

const cardOf = (outcomes: Outcome[]): InningsCard => {
  const { balls } = playBalls(outcomes);
  const card = balls.reduce<Scorecard | null>((next, event) => applyBall(next, event), null);
  const innings = card?.innings[0];
  if (!innings) throw new Error('no innings');
  return innings;
};
const wickets = Array.from({ length: 10 }, () => ball('bowled'));

const full = cardOf([
  ball('legal', 6),
  ball('legal', 4),
  ball('wide'),
  ball('legal', 1),
  ...wickets,
]);

test('facts are computed from the card', () => {
  const plain = findHighlights(full).map(({ id }) => id);
  expect(plain).toEqual([
    'TOP_SCORER',
    'TOP_BOWLER',
    'BEST_OVER',
    'BOUNDARIES',
    'TOTAL',
    'DELIVERIES',
    'EXTRAS',
  ]);
  expect(headline(full)).toMatch(/ 12\/10 in 2\.1 overs$/);
  expect(plainHighlights(findHighlights(full))[0]).toBe('Arjun top-scored with 11 runs.');
});

test('ten first-ball wickets still give three true highlights', () => {
  const short = findHighlights(cardOf(wickets));
  expect(plainHighlights(short)).toHaveLength(3);
  expect(plainHighlights(short).join(' ')).not.toMatch(/undefined|NaN|\{/);
  expect(short.map(({ id }) => id)).not.toContain('TOP_SCORER');
});

describe('what the model sends back', () => {
  const candidates = findHighlights(full);
  const good = [
    { id: 'BOUNDARIES', line: 'The batters hit {fours} and {sixes}.' },
    { id: 'TOP_SCORER', line: '{player} led the way with {runs}.' },
    { id: 'EXTRAS', line: 'The bowlers gave away {extras}.' },
  ];

  test('three supported facts are filled from the card', () => {
    expect(checkHighlights(candidates, { highlights: good })).toEqual([
      'The batters hit 1 four and 1 six.',
      'Arjun led the way with 11 runs.',
      'The bowlers gave away 1 extra.',
    ]);
  });

  test.each([
    ['two highlights', good.slice(0, 2)],
    ['four highlights', [...good, { id: 'TOTAL', line: '{team} finished on {score}.' }]],
    ['the same fact twice', [good[0], good[0], good[1]]],
    [
      'a fact that is not on offer',
      [...good.slice(0, 2), { id: 'HAT_TRICK', line: '{player} made it.' }],
    ],
    [
      'a number of its own',
      [...good.slice(0, 2), { id: 'EXTRAS', line: 'The bowlers gave away 9 {extras}.' }],
    ],
    [
      'a missing value',
      [...good.slice(0, 2), { id: 'EXTRAS', line: 'The bowlers gave away extras.' }],
    ],
    ['a claim of its own', [...good.slice(0, 2), { id: 'EXTRAS', line: 'A record {extras}.' }]],
    ['no list at all', undefined],
  ])('%s is refused', (_, highlights) => {
    expect(checkHighlights(candidates, { highlights })).toBeNull();
  });

  test('it is shown which facts exist, not their values', () => {
    expect(summaryPrompt(candidates).input).not.toMatch(/\d|Arjun|Noor/);
  });
});
