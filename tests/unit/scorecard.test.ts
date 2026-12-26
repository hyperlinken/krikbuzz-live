import type { Scorecard } from '@krikbuzz/contracts';
import {
  applyBall,
  ballChip,
  ballLabel,
  currentInnings,
  describeBall,
  topScorers,
} from '@krikbuzz/cricket';
import { describe, expect, it } from 'vitest';
import { ball, fixtureOutcomes, playBalls, vectors } from '../helpers/fixtures.ts';

const fold = (balls: ReturnType<typeof playBalls>['balls']) =>
  balls.reduce<Scorecard | null>((card, next) => applyBall(card, next), null);

describe('scorecard', () => {
  const { balls } = playBalls(fixtureOutcomes);
  const card = fold(balls.slice(0, 9));
  const innings = currentInnings(card);

  it('credits bat runs to batters and penalties to extras', () => {
    const runs = Object.fromEntries(innings?.batters.map((b) => [b.name, b.runs]) ?? []);
    expect(runs).toEqual(vectors.atSeq9.batterRuns);
    expect((innings?.wides ?? 0) + (innings?.noBalls ?? 0)).toBe(vectors.atSeq9.extras);
    expect(innings?.runs).toBe(vectors.atSeq9.teamRuns);
  });

  it('counts a no-ball as faced and a wide as not faced', () => {
    const dev = innings?.batters.find((batter) => batter.name === 'Dev');
    // No-ball, dot, six, bowled. The wide in between is not faced.
    expect(dev).toMatchObject({ runs: 10, balls: 4, fours: 1, sixes: 1 });
    expect(dev?.dismissal).toEqual({ bowler: 'Noor', seq: 7 });
  });

  it('charges the bowler for every run and tracks the over', () => {
    expect(innings?.bowlers).toEqual([
      { id: 'mum-07', name: 'Noor', legalBalls: 6, runs: 17, wickets: 1, extras: 3 },
    ]);
    expect(innings?.overs).toEqual([
      { over: 1, bowler: 'Noor', runs: 17, wickets: 1, closed: true, firstSeq: 1, lastSeq: 9 },
    ]);
    expect(innings?.fallOfWickets).toEqual([
      { wicket: 1, runs: 14, overs: '0.4', batter: 'Dev', seq: 7 },
    ]);
  });

  it('matches the score carried by the last ball', () => {
    expect(innings).toMatchObject({
      runs: balls[8]?.score.runs,
      wickets: balls[8]?.score.wickets,
      legalBalls: balls[8]?.score.legalBalls,
    });
  });

  it('names every batter level at the top', () => {
    expect(topScorers(card?.innings ?? [])).toEqual({ names: ['Dev'], runs: 10 });
    const level = fold(playBalls([ball('legal', 1), ball('legal', 1)]).balls);
    expect(topScorers(level?.innings ?? [])).toEqual({ names: ['Arjun', 'Dev'], runs: 1 });
    expect(topScorers([])).toBeNull();
  });

  it('starts a fresh card when the next game begins', () => {
    const next = balls[0];
    if (!next) throw new Error('missing ball');
    const rolled = applyBall(card, { ...next, cycleId: 8, seq: 10 });
    expect(rolled).toMatchObject({ cycleId: 8, throughSeq: 10 });
    expect(rolled.innings).toHaveLength(1);
    expect(rolled.innings[0]?.runs).toBe(1);
  });
});

describe('ball descriptions', () => {
  const { balls } = playBalls(fixtureOutcomes);

  it('writes the chips from the playbook over', () => {
    expect(balls.slice(0, 9).map(ballChip)).toEqual([
      'Wd',
      '1',
      'Nb+4',
      'Wd',
      '0',
      '6',
      'W',
      '2',
      '1',
    ]);
  });

  it('spells every chip out for screen readers', () => {
    expect(balls.slice(0, 7).map(ballLabel)).toEqual([
      'Wide, 1 run',
      '1 run',
      'No-ball plus 4 off the bat',
      'Wide, 1 run',
      'Dot ball',
      'Six',
      'Wicket, bowled',
    ]);
  });

  it('describes a ball from its own record alone', () => {
    expect(balls.slice(4, 9).map(describeBall)).toEqual([
      'No run for Dev off the free hit.',
      'Six for Dev.',
      'Dev is bowled by Noor.',
      'Two for Kabir.',
      'Kabir takes a single.',
    ]);
  });
});
