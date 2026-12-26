import type {
  BallEvent,
  InningsNumber,
  MatchPhase,
  MatchResult,
  PlayerId,
  TeamId,
} from '@krikbuzz/contracts';
import { teamById } from './teams.ts';

export interface BatterLine {
  id: PlayerId;
  name: string;
  runs: number;
  /** A no-ball counts as a ball faced. A wide does not. */
  balls: number;
  fours: number;
  sixes: number;
  dismissal: { bowler: string; seq: number } | null;
}

export interface BowlerLine {
  id: PlayerId;
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  extras: number;
}

export interface OverLine {
  over: number;
  bowler: string;
  runs: number;
  wickets: number;
  closed: boolean;
  firstSeq: number;
  lastSeq: number;
}

export interface FallOfWicket {
  wicket: number;
  runs: number;
  overs: string;
  batter: string;
  seq: number;
}

export interface InningsCard {
  innings: InningsNumber;
  battingTeam: TeamId;
  bowlingTeam: TeamId;
  target: number | null;
  runs: number;
  wickets: number;
  legalBalls: number;
  wides: number;
  noBalls: number;
  /** Batters who have reached the crease, in batting order. */
  batters: BatterLine[];
  /** Bowlers in the order they first bowled. */
  bowlers: BowlerLine[];
  overs: OverLine[];
  fallOfWickets: FallOfWicket[];
  strikerId: PlayerId | null;
  nonStrikerId: PlayerId | null;
  freeHit: boolean;
  closed: boolean;
}

/** One game's card, rebuilt by folding its balls. Server and client share this code. */
export interface Scorecard {
  cycleId: number;
  throughSeq: number;
  innings: InningsCard[];
  phase: MatchPhase;
  result: MatchResult | null;
}

const newBatter = (team: TeamId, id: PlayerId): BatterLine => ({
  id,
  name: teamById(team).players.find((player) => player.id === id)?.name ?? id,
  runs: 0,
  balls: 0,
  fours: 0,
  sixes: 0,
  dismissal: null,
});

function withBatters(batters: BatterLine[], team: TeamId, ids: Array<PlayerId | null>) {
  const missing = ids.filter(
    (id): id is PlayerId => id !== null && !batters.some((batter) => batter.id === id),
  );
  return missing.length === 0 ? batters : [...batters, ...missing.map((id) => newBatter(team, id))];
}

/** Replaces the line that matches, or appends a new one. */
function upsert<T>(lines: T[], matches: (line: T) => boolean, make: (current?: T) => T): T[] {
  const index = lines.findIndex(matches);
  if (index === -1) return [...lines, make()];
  return lines.map((line, position) => (position === index ? make(line) : line));
}

function openInnings(ball: BallEvent): InningsCard {
  return {
    innings: ball.innings,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    target: ball.target,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    wides: 0,
    noBalls: 0,
    batters: [],
    bowlers: [],
    overs: [],
    fallOfWickets: [],
    strikerId: null,
    nonStrikerId: null,
    freeHit: false,
    closed: false,
  };
}

function applyToInnings(card: InningsCard, ball: BallEvent): InningsCard {
  const faced = ball.kind === 'wide' ? 0 : 1;
  const wicket = ball.wicket ? 1 : 0;

  const batters = withBatters(card.batters, card.battingTeam, [
    ball.strikerId,
    ball.nonStrikerId,
  ]).map((batter) =>
    batter.id === ball.strikerId
      ? {
          ...batter,
          runs: batter.runs + ball.batRuns,
          balls: batter.balls + faced,
          fours: batter.fours + (ball.batRuns === 4 ? 1 : 0),
          sixes: batter.sixes + (ball.batRuns === 6 ? 1 : 0),
          dismissal: ball.wicket ? { bowler: ball.bowler, seq: ball.seq } : batter.dismissal,
        }
      : batter,
  );

  const wickets = card.wickets + wicket;
  const runs = card.runs + ball.totalRuns;
  return {
    ...card,
    runs,
    wickets,
    legalBalls: card.legalBalls + (ball.legal ? 1 : 0),
    wides: card.wides + (ball.kind === 'wide' ? 1 : 0),
    noBalls: card.noBalls + (ball.kind === 'no_ball' ? 1 : 0),
    batters: withBatters(batters, card.battingTeam, [ball.next.strikerId, ball.next.nonStrikerId]),
    bowlers: upsert(
      card.bowlers,
      (line) => line.id === ball.bowlerId,
      (line) => ({
        id: ball.bowlerId,
        name: ball.bowler,
        legalBalls: (line?.legalBalls ?? 0) + (ball.legal ? 1 : 0),
        runs: (line?.runs ?? 0) + ball.totalRuns,
        wickets: (line?.wickets ?? 0) + wicket,
        extras: (line?.extras ?? 0) + ball.extras,
      }),
    ),
    overs: upsert(
      card.overs,
      (line) => line.over === ball.over,
      (line) => ({
        over: ball.over,
        bowler: ball.bowler,
        runs: (line?.runs ?? 0) + ball.totalRuns,
        wickets: (line?.wickets ?? 0) + wicket,
        closed: ball.overClosed,
        firstSeq: line?.firstSeq ?? ball.seq,
        lastSeq: ball.seq,
      }),
    ),
    fallOfWickets: ball.wicket
      ? [
          ...card.fallOfWickets,
          { wicket: wickets, runs, overs: ball.score.overs, batter: ball.striker, seq: ball.seq },
        ]
      : card.fallOfWickets,
    strikerId: ball.next.strikerId,
    nonStrikerId: ball.next.nonStrikerId,
    freeHit: ball.next.freeHit,
    closed: ball.phase !== 'live',
  };
}

/** Folds one ball into the card. A ball from a new game starts a fresh card. */
export function applyBall(card: Scorecard | null, ball: BallEvent): Scorecard {
  const sameGame = card?.cycleId === ball.cycleId ? card : null;
  const innings = sameGame?.innings ?? [];
  const current = innings.find((entry) => entry.innings === ball.innings) ?? openInnings(ball);
  const updated = applyToInnings(current, ball);
  return {
    cycleId: ball.cycleId,
    throughSeq: ball.seq,
    innings: [...innings.filter((entry) => entry.innings !== ball.innings), updated].sort(
      (a, b) => a.innings - b.innings,
    ),
    phase: ball.phase,
    result: ball.result,
  };
}

export function currentInnings(card: Scorecard | null): InningsCard | null {
  return card?.innings.at(-1) ?? null;
}

export interface TopScorers {
  names: string[];
  runs: number;
}

/** Every batter level on the highest score. Extras belong to no one. */
export function topScorers(innings: InningsCard[]): TopScorers | null {
  const batters = innings.flatMap((card) => card.batters);
  const runs = Math.max(0, ...batters.map((batter) => batter.runs));
  if (runs === 0) return null;
  return { runs, names: batters.filter((batter) => batter.runs === runs).map((b) => b.name) };
}
