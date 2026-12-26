import type {
  DeliveryKind,
  InningsNumber,
  MatchPhase,
  MatchResult,
  PlayerId,
  PredictionTarget,
  TeamId,
} from '@krikbuzz/contracts';
import {
  BALLS_PER_INNINGS,
  BALLS_PER_OVER,
  OVERS_PER_INNINGS,
  WICKETS_PER_INNINGS,
} from '@krikbuzz/contracts';
import { battingFirst, bowlerFor, opponentOf, teamById } from './teams.ts';

export interface Outcome {
  kind: DeliveryKind;
  batRuns: number;
}

/** Everything the next delivery depends on. Small enough to store on the match row. */
export interface MatchState {
  cycleId: number;
  innings: InningsNumber;
  battingTeam: TeamId;
  bowlingTeam: TeamId;
  phase: MatchPhase;
  target: number | null;
  runs: number;
  wickets: number;
  legalBalls: number;
  strikerId: PlayerId | null;
  nonStrikerId: PlayerId | null;
  /** Index into the batting order of the next batter to come in. */
  nextBatter: number;
  freeHit: boolean;
  /** The over of the most recent ball. `number` is 0 until the innings has started. */
  over: { number: number; deliveries: number; runs: number };
  result: MatchResult | null;
}

/** The facts of one delivery, before it has a sequence number or a timestamp. */
export interface Delivery {
  cycleId: number;
  innings: InningsNumber;
  over: number;
  deliveryInOver: number;
  strikerId: PlayerId;
  nonStrikerId: PlayerId;
  bowlerId: PlayerId;
  kind: DeliveryKind;
  batRuns: number;
  extras: number;
  legal: boolean;
  wicket: boolean;
  freeHit: boolean;
}

export interface Applied {
  delivery: Delivery;
  state: MatchState;
  /** Set when this ball closed its over, by a sixth legal ball or the end of the innings. */
  closedOver: { over: number; runs: number } | null;
  endedInnings: boolean;
}

const ALLOWED_BAT_RUNS: Record<DeliveryKind, readonly number[]> = {
  legal: [0, 1, 2, 3, 4, 6],
  wide: [0],
  no_ball: [0, 1, 4],
  bowled: [0],
};

function startInnings(
  cycleId: number,
  innings: InningsNumber,
  battingTeam: TeamId,
  target: number | null,
): MatchState {
  const order = teamById(battingTeam).players;
  return {
    cycleId,
    innings,
    battingTeam,
    bowlingTeam: opponentOf(battingTeam).id,
    phase: 'live',
    target,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: order[0]?.id ?? null,
    nonStrikerId: order[1]?.id ?? null,
    nextBatter: 2,
    freeHit: false,
    over: { number: 0, deliveries: 0, runs: 0 },
    result: null,
  };
}

export function startCycle(cycleId: number): MatchState {
  return startInnings(cycleId, 1, battingFirst(cycleId).id, null);
}

/**
 * The state the next ball will be bowled from. A finished innings stays on display until
 * the next ball arrives, so the hand-over happens here and not when the innings ends.
 */
export function readyForBall(state: MatchState): MatchState {
  if (state.phase === 'live') return state;
  if (state.phase === 'cycle_over') return startCycle(state.cycleId + 1);
  return startInnings(state.cycleId, 2, state.bowlingTeam, state.runs + 1);
}

function chaseResult(state: MatchState, target: number): MatchResult {
  if (state.runs >= target) {
    const inHand = WICKETS_PER_INNINGS - state.wickets;
    return {
      outcome: 'win',
      winner: state.battingTeam,
      text: `${teamById(state.battingTeam).name} won by ${inHand} ${inHand === 1 ? 'wicket' : 'wickets'}`,
    };
  }
  const margin = target - 1 - state.runs;
  if (margin === 0) return { outcome: 'tie', winner: null, text: 'Match tied' };
  return {
    outcome: 'win',
    winner: state.bowlingTeam,
    text: `${teamById(state.bowlingTeam).name} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`,
  };
}

/**
 * Applies one delivery. Pure: no clock, no randomness, no I/O.
 * The simulator bowls a deliberately small set of outcomes, so byes, leg byes, run outs,
 * catches and overthrows do not exist here.
 */
export function applyDelivery(previous: MatchState, outcome: Outcome): Applied {
  if (previous.phase !== 'live') throw new Error('The innings is over. Call readyForBall first.');
  const { strikerId, nonStrikerId } = previous;
  if (!strikerId || !nonStrikerId) throw new Error('A live innings always has two batters.');
  if (!ALLOWED_BAT_RUNS[outcome.kind].includes(outcome.batRuns)) {
    throw new Error(`A ${outcome.kind} delivery cannot score ${outcome.batRuns} off the bat.`);
  }
  if (outcome.kind === 'bowled' && previous.freeHit) {
    throw new Error('A batter cannot be bowled on a free hit.');
  }

  const legal = outcome.kind === 'legal' || outcome.kind === 'bowled';
  const wicket = outcome.kind === 'bowled';
  const extras = outcome.kind === 'wide' || outcome.kind === 'no_ball' ? 1 : 0;
  const total = outcome.batRuns + extras;

  // Six legal balls close an over, so the next attempt belongs to a new one even if it is a wide.
  const over = Math.floor(previous.legalBalls / BALLS_PER_OVER) + 1;
  const continuing = previous.over.number === over;
  const deliveryInOver = continuing ? previous.over.deliveries + 1 : 1;
  const overRuns = (continuing ? previous.over.runs : 0) + total;

  const runs = previous.runs + total;
  const wickets = previous.wickets + (wicket ? 1 : 0);
  const legalBalls = previous.legalBalls + (legal ? 1 : 0);
  const overComplete = legal && legalBalls % BALLS_PER_OVER === 0;

  let onStrike: PlayerId | null = strikerId;
  let offStrike: PlayerId | null = nonStrikerId;
  let nextBatter = previous.nextBatter;
  if (wicket) {
    onStrike = teamById(previous.battingTeam).players[nextBatter]?.id ?? null;
    nextBatter += 1;
  }
  // Only runs the batters actually ran change ends. The penalty run does not.
  if (outcome.batRuns % 2 === 1) [onStrike, offStrike] = [offStrike, onStrike];
  if (overComplete) [onStrike, offStrike] = [offStrike, onStrike];

  let freeHit = previous.freeHit;
  if (outcome.kind === 'no_ball') freeHit = true;
  else if (legal) freeHit = false;

  const chased = previous.target !== null && runs >= previous.target;
  const endedInnings =
    chased || wickets === WICKETS_PER_INNINGS || legalBalls === BALLS_PER_INNINGS;

  const state: MatchState = {
    ...previous,
    runs,
    wickets,
    legalBalls,
    strikerId: onStrike,
    nonStrikerId: offStrike,
    nextBatter,
    freeHit: endedInnings ? false : freeHit,
    over: { number: over, deliveries: deliveryInOver, runs: overRuns },
  };
  if (endedInnings) {
    state.phase = previous.innings === 1 ? 'innings_over' : 'cycle_over';
    if (previous.target !== null) state.result = chaseResult(state, previous.target);
  }

  return {
    delivery: {
      cycleId: previous.cycleId,
      innings: previous.innings,
      over,
      deliveryInOver,
      strikerId,
      nonStrikerId,
      bowlerId: bowlerFor(teamById(previous.bowlingTeam), over).id,
      kind: outcome.kind,
      batRuns: outcome.batRuns,
      extras,
      legal,
      wicket,
      freeHit: previous.freeHit,
    },
    state,
    closedOver: overComplete || endedInnings ? { over, runs: overRuns } : null,
    endedInnings,
  };
}

/**
 * The one over fans may predict right now. An over locks on its first attempt, legal or not,
 * so this looks at the over of the latest ball and never at the legal-ball count alone.
 */
export function openTarget(
  state: Pick<MatchState, 'cycleId' | 'innings' | 'phase'> & { over: { number: number } },
): PredictionTarget {
  if (state.phase === 'cycle_over') return { cycleId: state.cycleId + 1, innings: 1, over: 1 };
  if (state.phase === 'innings_over') return { cycleId: state.cycleId, innings: 2, over: 1 };
  if (state.over.number < OVERS_PER_INNINGS) {
    return { cycleId: state.cycleId, innings: state.innings, over: state.over.number + 1 };
  }
  return state.innings === 1
    ? { cycleId: state.cycleId, innings: 2, over: 1 }
    : { cycleId: state.cycleId + 1, innings: 1, over: 1 };
}
