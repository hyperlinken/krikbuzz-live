import type { Bucket, DeliveryKind, ErrorCode } from './constants.ts';

export type InningsNumber = 1 | 2;
export type TeamId = string;
export type PlayerId = string;

export interface Player {
  id: PlayerId;
  name: string;
}

export interface Team {
  id: TeamId;
  name: string;
  short: string;
  /** Batting order. */
  players: Player[];
}

export interface PredictionTarget {
  cycleId: number;
  innings: InningsNumber;
  over: number;
}

export interface Score {
  runs: number;
  wickets: number;
  /** Legal deliveries only. Wides and no-balls never count. */
  legalBalls: number;
  /** Completed legal deliveries as `whole.remainder`, e.g. "8.3". */
  overs: string;
  /** Runs per six legal balls, rounded to two decimals. 0 before the first legal ball. */
  runRate: number;
}

/** What the match is doing once this ball has been applied. */
export type MatchPhase = 'live' | 'innings_over' | 'cycle_over';

export interface MatchResult {
  outcome: 'win' | 'tie';
  winner: TeamId | null;
  text: string;
}

export type CommentarySource = 'ai' | 'feed';

export interface Commentary {
  text: string;
  /** `ai` was written by the model. `feed` is the deterministic description of the ball. */
  source: CommentarySource;
}

/** One stored delivery. The same bytes are used for live fan-out and for replay. */
export interface BallEvent {
  type: 'ball';
  matchId: string;
  cycleId: number;
  seq: number;
  innings: InningsNumber;
  /** One-based. */
  over: number;
  /** Counts every attempt in the over, including wides and no-balls. */
  deliveryInOver: number;
  legal: boolean;
  battingTeam: TeamId;
  bowlingTeam: TeamId;
  strikerId: PlayerId;
  striker: string;
  nonStrikerId: PlayerId;
  nonStriker: string;
  bowlerId: PlayerId;
  bowler: string;
  kind: DeliveryKind;
  /** Runs off the bat. These are the only runs credited to the striker. */
  batRuns: number;
  /** Penalty runs: one for a wide, one for a no-ball. */
  extras: number;
  totalRuns: number;
  wicket: boolean;
  /** True when this ball was itself bowled as a free hit. */
  freeHit: boolean;
  score: Score;
  /** Total runs in this over so far, including this ball. */
  overRuns: number;
  /** True when this ball closed the over, by a sixth legal ball or the end of the innings. */
  overClosed: boolean;
  target: number | null;
  /** The pair and free-hit state for the next ball. The striker is null once all out. */
  next: { strikerId: PlayerId | null; nonStrikerId: PlayerId | null; freeHit: boolean };
  phase: MatchPhase;
  result: MatchResult | null;
  openPrediction: PredictionTarget;
  occurredAt: string;
}

/** A ball read over HTTP also carries its commentary line. */
export interface StoredBall extends BallEvent {
  commentary: Commentary;
}

export interface CommentaryEvent {
  type: 'commentary';
  matchId: string;
  ballSeq: number;
  text: string;
  source: CommentarySource;
}

export interface ChatMessage {
  id: number;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface ChatEvent {
  type: 'chat';
  matchId: string;
  message: ChatMessage;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
}

export interface LeaderboardEvent {
  type: 'leaderboard';
  matchId: string;
  cycleId: number;
  asOfSeq: number;
  rows: LeaderboardRow[];
}

export interface InningsSummary {
  cycleId: number;
  innings: InningsNumber;
  throughSeq: number;
  headline: string;
  highlights: string[];
  source: CommentarySource;
}

export interface InningsSummaryEvent extends InningsSummary {
  type: 'innings_summary';
  matchId: string;
}

/** Sent once per connection when replay has caught up with live. */
export interface SyncEvent {
  type: 'sync';
  matchId: string;
  throughSeq: number;
}

/** Sent before closing with 4409 when `since` is ahead of the stored history. */
export interface ResetEvent {
  type: 'reset';
  matchId: string;
  headSeq: number;
}

export type ServerEvent =
  | BallEvent
  | CommentaryEvent
  | ChatEvent
  | LeaderboardEvent
  | InningsSummaryEvent
  | SyncEvent
  | ResetEvent;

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

/** Everything a fan needs to draw the page at one instant. The socket continues from `lastSeq`. */
export interface MatchSnapshot {
  matchId: string;
  lastSeq: number;
  cycleId: number;
  teams: Team[];
  /** Null until the very first ball. */
  scorecard: Scorecard | null;
  recentBalls: StoredBall[];
  openPrediction: PredictionTarget;
  /** The game before this one, so its result stays readable after the next has started. */
  previousGame: { cycleId: number; text: string } | null;
  summaries: InningsSummary[];
  ballIntervalMs: number;
  /** The page lets go of the match after this long without a touch or a key. 0 never does. */
  idlePauseMinutes: number;
}

/** The card exactly as it stood after one ball, used as evidence for an Ask answer. */
export interface ScorecardAt {
  asOfSeq: number;
  scorecard: Scorecard | null;
}

export interface OwnPredictions {
  cycleId: number;
  predictions: Prediction[];
  rank: LeaderboardRow | null;
}

export type Role = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export type PredictionStatus = 'pending' | 'scored' | 'void';

export interface Prediction extends PredictionTarget {
  bucket: Bucket;
  status: PredictionStatus;
  points: number | null;
  /** The over's final total, once it has been scored. */
  actualRuns: number | null;
  submittedAt: string;
}

export interface MatchListItem {
  id: string;
  teams: Array<Pick<Team, 'id' | 'name' | 'short'>>;
  cycleId: number;
  innings: InningsNumber;
  battingTeam: TeamId;
  score: Score;
  target: number | null;
  phase: MatchPhase;
  lastSeq: number;
  currentOver: number;
  openPrediction: PredictionTarget;
}

export interface ErrorResponse {
  error: { code: ErrorCode; message: string };
}
