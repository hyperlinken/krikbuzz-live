import type {
  BallEvent,
  Commentary,
  InningsSummary,
  MatchSnapshot,
  PredictionTarget,
  Scorecard,
  StoredBall,
  Team,
} from '@krikbuzz/contracts';
import { applyBall, describeBall } from '@krikbuzz/cricket';

/** Older rows can be loaded again, so the page only needs to hold about one game. */
const KEPT_BALLS = 300;
/** Balls held back behind a gap. A longer queue means the connection should start again. */
const MAX_EARLY = 100;

/** Everything on screen about the match, always as of one ball: `lastSeq`. */
export interface Feed {
  matchId: string;
  teams: Team[];
  cycleId: number;
  /** The last ball applied with none missing before it. This is the reconnect cursor. */
  lastSeq: number;
  scorecard: Scorecard | null;
  /** Recent balls, oldest first. */
  balls: StoredBall[];
  openPrediction: PredictionTarget;
  previousGame: { cycleId: number; text: string } | null;
  summaries: InningsSummary[];
  ballIntervalMs: number;
  idlePauseMinutes: number;
  /** Balls that arrived ahead of a gap. They stay out of the score until the gap is filled. */
  early: BallEvent[];
}

export function fromSnapshot(snapshot: MatchSnapshot): Feed {
  const { recentBalls, ...rest } = snapshot;
  return { ...rest, balls: recentBalls, early: [] };
}

const withCommentary = (ball: BallEvent | StoredBall): StoredBall =>
  'commentary' in ball
    ? ball
    : { ...ball, commentary: { text: describeBall(ball), source: 'feed' } };

/**
 * Applies balls strictly in order. Repeats are ignored, and a ball that skips ahead waits in
 * `early`, so the score can never count a ball twice or move past one that is missing.
 */
export function applyBalls(feed: Feed, incoming: Array<BallEvent | StoredBall>): Feed {
  const waiting = new Map(
    [...feed.early, ...incoming]
      .filter((ball) => ball.seq > feed.lastSeq)
      .map((ball) => [ball.seq, ball]),
  );
  let { lastSeq, scorecard, cycleId, openPrediction, previousGame, summaries } = feed;
  const added: StoredBall[] = [];
  for (let ball = waiting.get(lastSeq + 1); ball; ball = waiting.get(lastSeq + 1)) {
    waiting.delete(ball.seq);
    if (ball.cycleId !== cycleId && scorecard?.result) {
      previousGame = { cycleId, text: scorecard.result.text };
    }
    scorecard = applyBall(scorecard, ball);
    ({ seq: lastSeq, cycleId, openPrediction } = ball);
    added.push(withCommentary(ball));
  }
  if (cycleId !== feed.cycleId) {
    summaries = summaries.filter((summary) => summary.cycleId >= cycleId - 1);
  }
  return {
    ...feed,
    lastSeq,
    scorecard,
    cycleId,
    openPrediction,
    previousGame,
    summaries,
    balls: added.length === 0 ? feed.balls : [...feed.balls, ...added].slice(-KEPT_BALLS),
    early: [...waiting.values()].sort((a, b) => a.seq - b.seq).slice(0, MAX_EARLY),
  };
}

/** Attaches late lines to balls already on screen. It can never add a ball or move the cursor. */
export function applyCommentary(feed: Feed, lines: Map<number, Commentary>): Feed {
  const changes = (ball: StoredBall) => {
    const line = lines.get(ball.seq);
    return line?.source === 'ai' && line.text !== ball.commentary.text ? line : null;
  };
  if (!feed.balls.some(changes)) return feed;
  return {
    ...feed,
    balls: feed.balls.map((ball) => {
      const commentary = changes(ball);
      return commentary ? { ...ball, commentary } : ball;
    }),
  };
}

export function applySummary(feed: Feed, summary: InningsSummary): Feed {
  const others = feed.summaries.filter(
    (known) => known.cycleId !== summary.cycleId || known.innings !== summary.innings,
  );
  return { ...feed, summaries: [...others, summary].sort((a, b) => a.throughSeq - b.throughSeq) };
}

/** Puts balls from earlier in the game in front of the ones already shown. */
export function addEarlier(feed: Feed, older: StoredBall[]): Feed {
  const first = feed.balls[0]?.seq ?? Number.POSITIVE_INFINITY;
  return { ...feed, balls: [...older.filter((ball) => ball.seq < first), ...feed.balls] };
}

/** What a fan missed while away. `runs` is null when there were too many balls to list. */
export interface Recap {
  from: number;
  to: number;
  balls: number;
  runs: number | null;
  wickets: number | null;
}

export function recapSince(feed: Feed, seenThrough: number): Recap | null {
  const count = feed.lastSeq - seenThrough;
  if (count <= 0) return null;
  const missed = feed.balls.filter((ball) => ball.seq > seenThrough);
  const listed = missed.length === count;
  return {
    from: seenThrough + 1,
    to: feed.lastSeq,
    balls: count,
    runs: listed ? missed.reduce((sum, ball) => sum + ball.totalRuns, 0) : null,
    wickets: listed ? missed.filter((ball) => ball.wicket).length : null,
  };
}
