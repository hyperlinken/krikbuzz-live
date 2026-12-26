import { ballEvent } from '@krikbuzz/contracts/schemas';
import type { MatchState } from '@krikbuzz/cricket';
import {
  applyDelivery,
  BOWLING_PLAN,
  battingFirst,
  bucketFor,
  decodeGenerator,
  encodeGenerator,
  formatOvers,
  nextOutcome,
  OUTCOME_WEIGHTS,
  openTarget,
  pointsFor,
  readyForBall,
  runRate,
  scoreOf,
  seedGenerator,
  startCycle,
  teamById,
} from '@krikbuzz/cricket';
import { describe, expect, it } from 'vitest';
import { ball, FIXTURE_CYCLE, fixtureOutcomes, playBalls, vectors } from '../helpers/fixtures.ts';

const nameOf = (state: MatchState, id: string | null) =>
  teamById(state.battingTeam).players.find((player) => player.id === id)?.name;

/** A second innings (or late first innings) set up mid-over, for the terminal cases. */
function midInnings(overrides: Partial<MatchState>): MatchState {
  return { ...startCycle(FIXTURE_CYCLE), nextBatter: 6, ...overrides };
}

describe('reference deliveries', () => {
  const { balls, state } = playBalls(fixtureOutcomes);

  it.each(vectors.deliveries.map((delivery, index) => ({ index, ...delivery })))(
    'ball $expect.seq: $input.kind $input.batRuns gives $expect.runs/$expect.wickets',
    ({ index, expect: want }) => {
      const got = balls[index];
      if (!got) throw new Error('missing ball');
      expect(got.seq).toBe(want.seq);
      expect(got.over).toBe(want.over);
      expect(got.striker).toBe(want.strikerBefore);
      expect(got.score.runs).toBe(want.runs);
      expect(got.score.wickets).toBe(want.wickets);
      expect(got.score.legalBalls).toBe(want.legalBalls);
      expect(got.score.overs).toBe(want.overs);
      expect(got.score.runRate).toBeCloseTo(want.runRate, 2);
      expect(nameOf(state, got.next.strikerId)).toBe(want.strikerAfter);
      expect(got.next.freeHit).toBe(want.freeHitNext);
      expect(() => ballEvent.parse(got)).not.toThrow();
    },
  );

  it('opens over 2 for predictions once over 1 is under way, and over 3 on its first wide', () => {
    expect(balls[7]?.openPrediction).toEqual({ cycleId: 7, innings: 1, over: 2 });
    expect(balls[8]?.openPrediction).toEqual(vectors.atSeq9.openTarget);
    expect(balls[9]?.openPrediction).toEqual({ cycleId: 7, innings: 1, over: 3 });
  });
});

describe('buckets and points', () => {
  it.each(vectors.bucketEdges)('$runs runs falls in $bucket', ({ runs, bucket }) => {
    expect(bucketFor(runs)).toBe(bucket);
  });

  it('scores all nine picks from the matrix', () => {
    const { order, points } = vectors.scoringMatrix;
    for (const [row, picked] of order.entries()) {
      for (const [column, actual] of order.entries()) {
        expect(pointsFor(picked, actual), `${picked} against ${actual}`).toBe(
          points[row]?.[column],
        );
      }
    }
  });
});

describe('display figures', () => {
  it('shows 75/2 after 8.3 at a run rate of 8.82', () => {
    expect(formatOvers(51)).toBe('8.3');
    expect(scoreOf(75, 2, 51).runRate).toBe(8.82);
  });

  it('has no run rate before the first legal ball', () => {
    expect(runRate(3, 0)).toBe(0);
  });
});

describe('innings endings', () => {
  it('lets a wide win the chase and scores the over it interrupted', () => {
    const state = midInnings({
      innings: 2,
      battingTeam: 'MUM',
      bowlingTeam: 'DEL',
      target: 102,
      runs: 101,
      wickets: 4,
      legalBalls: 92,
      strikerId: 'mum-01',
      nonStrikerId: 'mum-02',
      over: { number: 16, deliveries: 2, runs: 2 },
    });
    const applied = applyDelivery(state, ball('wide'));
    expect(applied.state).toMatchObject({ runs: 102, wickets: 4, phase: 'cycle_over' });
    expect(formatOvers(applied.state.legalBalls)).toBe('15.2');
    expect(applied.closedOver).toEqual({ over: 16, runs: 3 });
    expect(bucketFor(3)).toBe('0-5');
    expect(applied.state.result).toMatchObject({
      winner: 'MUM',
      text: 'Mumbai Tides won by 6 wickets',
    });
    expect(openTarget(applied.state)).toEqual({ cycleId: 8, innings: 1, over: 1 });
    expect(readyForBall(applied.state)).toMatchObject({ cycleId: 8, innings: 1, runs: 0 });
  });

  it('closes the over once when the tenth wicket is also the sixth legal ball', () => {
    const state = midInnings({
      runs: 99,
      wickets: 9,
      legalBalls: 89,
      nextBatter: 11,
      strikerId: 'del-10',
      nonStrikerId: 'del-11',
      over: { number: 15, deliveries: 5, runs: 4 },
    });
    const applied = applyDelivery(state, ball('bowled'));
    expect(applied.state).toMatchObject({ runs: 99, wickets: 10, phase: 'innings_over' });
    expect(formatOvers(applied.state.legalBalls)).toBe('15.0');
    expect(applied.closedOver).toEqual({ over: 15, runs: 4 });
    const next = readyForBall(applied.state);
    expect(next).toMatchObject({ cycleId: 7, innings: 2, target: 100, battingTeam: 'MUM' });
    expect(openTarget(applied.state)).toEqual({ cycleId: 7, innings: 2, over: 1 });
  });

  it('records a tie when the last ball levels the scores', () => {
    const state = midInnings({
      innings: 2,
      battingTeam: 'MUM',
      bowlingTeam: 'DEL',
      target: 151,
      runs: 149,
      wickets: 6,
      legalBalls: 119,
      strikerId: 'mum-07',
      nonStrikerId: 'mum-08',
      over: { number: 20, deliveries: 5, runs: 7 },
    });
    const applied = applyDelivery(state, ball('legal', 1));
    expect(applied.state).toMatchObject({ runs: 150, phase: 'cycle_over' });
    expect(formatOvers(applied.state.legalBalls)).toBe('20.0');
    expect(applied.state.result).toEqual({ outcome: 'tie', winner: null, text: 'Match tied' });
  });

  it('offers the next innings, then the next game, once the last over is under way', () => {
    const last = { number: 20, deliveries: 1, runs: 1 };
    expect(openTarget(midInnings({ over: last }))).toEqual({ cycleId: 7, innings: 2, over: 1 });
    expect(openTarget(midInnings({ innings: 2, over: last }))).toEqual({
      cycleId: 8,
      innings: 1,
      over: 1,
    });
  });
});

describe('impossible deliveries', () => {
  it('refuses a bowled wicket on a free hit', () => {
    const afterNoBall = applyDelivery(startCycle(1), ball('no_ball')).state;
    expect(() => applyDelivery(afterNoBall, ball('bowled'))).toThrow(/free hit/);
  });

  it('refuses runs a delivery cannot produce', () => {
    expect(() => applyDelivery(startCycle(1), ball('wide', 4))).toThrow();
    expect(() => applyDelivery(startCycle(1), ball('legal', 5))).toThrow();
  });

  it('refuses to bowl into a finished innings', () => {
    const finished: MatchState = { ...startCycle(1), phase: 'innings_over' };
    expect(() => applyDelivery(finished, ball('legal'))).toThrow(/readyForBall/);
  });
});

describe('fixed plans', () => {
  it('gives five bowlers four overs each and never two in a row', () => {
    expect(BOWLING_PLAN).toHaveLength(20);
    for (let slot = 0; slot < 5; slot += 1) {
      expect(BOWLING_PLAN.filter((entry) => entry === slot)).toHaveLength(4);
    }
    for (const [index, slot] of BOWLING_PLAN.entries()) {
      expect(slot).not.toBe(BOWLING_PLAN[index - 1]);
    }
  });

  it('uses weights that add up to 100', () => {
    expect(OUTCOME_WEIGHTS.reduce((sum, entry) => sum + entry.weight, 0)).toBe(100);
  });
});

describe('a thousand seeded games', () => {
  it('always balances the books', () => {
    const results = { win: 0, tie: 0 };
    for (let game = 1; game <= 1000; game += 1) {
      let generator = seedGenerator([game, game * 7919, 0x9e37, 1]);
      let state = startCycle(game);
      expect(state.battingTeam).toBe(battingFirst(game).id);
      // These totals are kept separately from the engine's own.
      let bat = 0;
      let extras = 0;
      let wickets = 0;
      let legal = 0;
      let overLegal = 0;
      let firstInnings = 0;
      const batterRuns = new Map<string, number>();
      const bowlerOvers = new Map<string, Set<number>>();

      while (state.phase !== 'cycle_over') {
        if (state.phase === 'innings_over') {
          state = readyForBall(state);
          expect(state.target).toBe(firstInnings + 1);
          bat = extras = wickets = legal = overLegal = 0;
          batterRuns.clear();
          bowlerOvers.clear();
        }
        const drawn = nextOutcome(generator, state.freeHit);
        generator = drawn.state;
        const wasFreeHit = state.freeHit;
        const {
          delivery,
          state: after,
          closedOver,
          endedInnings,
        } = applyDelivery(state, drawn.outcome);
        bat += delivery.batRuns;
        extras += delivery.extras;
        legal += delivery.legal ? 1 : 0;
        overLegal += delivery.legal ? 1 : 0;
        wickets += delivery.wicket ? 1 : 0;
        batterRuns.set(
          delivery.strikerId,
          (batterRuns.get(delivery.strikerId) ?? 0) + delivery.batRuns,
        );
        const overs = bowlerOvers.get(delivery.bowlerId) ?? new Set<number>();
        bowlerOvers.set(delivery.bowlerId, overs.add(delivery.over));

        if (after.runs !== bat + extras) throw new Error(`Runs drifted in game ${game}`);
        if (after.wickets !== wickets || after.legalBalls !== legal) {
          throw new Error(`Counts drifted in game ${game}`);
        }
        if (delivery.wicket && (wasFreeHit || !delivery.legal)) {
          throw new Error(`Impossible wicket in game ${game}`);
        }
        if (closedOver) {
          if (!endedInnings && overLegal !== 6) throw new Error(`Short over in game ${game}`);
          overLegal = 0;
        }
        if (endedInnings) {
          const sum = [...batterRuns.values()].reduce((total, runs) => total + runs, 0);
          expect(sum + extras).toBe(after.runs);
          expect(Math.max(...[...bowlerOvers.values()].map((set) => set.size))).toBeLessThan(5);
          if (after.innings === 1) firstInnings = after.runs;
          else {
            const { target } = after;
            if (target === null || !after.result) throw new Error('Finished without a result');
            const expected =
              after.runs >= target
                ? after.battingTeam
                : after.runs === target - 1
                  ? null
                  : after.bowlingTeam;
            expect(after.result.winner).toBe(expected);
            results[after.result.outcome] += 1;
          }
        }
        state = after;
      }
    }
    expect(results.win + results.tie).toBe(1000);
  });

  it('continues the same stream after a save and restore', () => {
    const live = seedGenerator([1, 2, 3, 4]);
    const restored = decodeGenerator(encodeGenerator(live));
    expect(nextOutcome(restored, false)).toEqual(nextOutcome(live, false));
    expect(() => decodeGenerator('1,2,x,4')).toThrow();
  });
});
