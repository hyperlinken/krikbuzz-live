import { readFileSync } from 'node:fs';
import type { BallEvent, Bucket, DeliveryKind } from '@krikbuzz/contracts';
import type { MatchState, Outcome } from '@krikbuzz/cricket';
import {
  applyDelivery,
  openTarget,
  readyForBall,
  scoreOf,
  startCycle,
  teamById,
} from '@krikbuzz/cricket';

export interface Vectors {
  deliveries: Array<{
    input: Outcome;
    expect: {
      seq: number;
      over: number;
      strikerBefore: string;
      runs: number;
      wickets: number;
      legalBalls: number;
      overs: string;
      runRate: number;
      strikerAfter: string;
      freeHitNext: boolean;
    };
  }>;
  atSeq9: {
    batterRuns: Record<string, number>;
    extras: number;
    teamRuns: number;
    bucket: Bucket;
    openTarget: { cycleId: number; innings: number; over: number };
  };
  bucketEdges: Array<{ runs: number; bucket: Bucket }>;
  scoringMatrix: { order: Bucket[]; points: number[][] };
  replay: Array<{
    id: string;
    since: number;
    headAtRead: number;
    commitDuringReplay: number[];
    wakeups: number[];
    expectedBallSeqs: number[];
  }>;
  clientMerge: {
    appliedThrough: number;
    inboundBallSeqs: number[];
    repairHTTP: number[];
    expectedApplyOrder: number[];
    lastAppliedSeq: number;
    lateCommentaryBallSeq: number;
    lastAppliedAfterCommentary: number;
  };
  chat: Array<{ atMs?: number[]; expect?: string[]; moderation?: ModerationCase[] }>;
  ask: AskCase[];
}

export interface ModerationCase {
  text: string;
  mockDecision: 'allow' | 'block' | 'timeout' | 'invalid';
  expect: string;
}

export interface AskCase {
  question: string;
  asOfSeq?: number;
  expectFacts?: {
    leaders?: string[];
    runs?: number;
    extras?: number;
    wickets?: number;
    overs?: string;
  };
  expect?: string;
  fixtureOverride?: { batterRuns: Record<string, number> };
}

export const vectors: Vectors = JSON.parse(
  readFileSync(new URL('../fixtures/krikbuzz-test-vectors.json', import.meta.url), 'utf8'),
);

export const FIXTURE_CYCLE = 7;

export const ball = (kind: DeliveryKind, batRuns = 0): Outcome => ({ kind, batRuns });

const nameIn = (teamId: string, id: string) =>
  teamById(teamId).players.find((player) => player.id === id)?.name ?? id;

/** Runs outcomes through the engine and wraps each one as a wire event, without a database. */
export function playBalls(
  outcomes: Outcome[],
  start: { state?: MatchState; seq?: number } = {},
): { balls: BallEvent[]; state: MatchState } {
  let state = start.state ?? startCycle(FIXTURE_CYCLE);
  let seq = start.seq ?? 0;
  const balls: BallEvent[] = [];
  for (const outcome of outcomes) {
    const applied = applyDelivery(readyForBall(state), outcome);
    const { delivery } = applied;
    state = applied.state;
    seq += 1;
    balls.push({
      type: 'ball',
      matchId: 'demo',
      seq,
      ...delivery,
      battingTeam: state.battingTeam,
      bowlingTeam: state.bowlingTeam,
      striker: nameIn(state.battingTeam, delivery.strikerId),
      nonStriker: nameIn(state.battingTeam, delivery.nonStrikerId),
      bowler: nameIn(state.bowlingTeam, delivery.bowlerId),
      totalRuns: delivery.batRuns + delivery.extras,
      score: scoreOf(state.runs, state.wickets, state.legalBalls),
      overRuns: state.over.runs,
      overClosed: applied.closedOver !== null,
      target: state.target,
      next: {
        strikerId: state.strikerId,
        nonStrikerId: state.nonStrikerId,
        freeHit: state.freeHit,
      },
      phase: state.phase,
      result: state.result,
      openPrediction: openTarget(state),
      occurredAt: new Date(Date.UTC(2026, 0, 1) + seq * 2400).toISOString(),
    });
  }
  return { balls, state };
}

export const fixtureOutcomes = vectors.deliveries.map((delivery) => delivery.input);
