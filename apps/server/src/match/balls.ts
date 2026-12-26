import type {
  BallEvent,
  DeliveryKind,
  InningsNumber,
  MatchPhase,
  MatchResult,
  StoredBall,
} from '@krikbuzz/contracts';
import { describeBall, openTarget, scoreOf } from '@krikbuzz/cricket';
import type { Queryable } from '../db/pool.ts';

interface BallRow {
  seq: number;
  cycle_id: number;
  innings: InningsNumber;
  over_no: number;
  delivery_in_over: number;
  striker_id: string;
  non_striker_id: string;
  bowler_id: string;
  striker: string;
  non_striker: string;
  bowler: string;
  kind: DeliveryKind;
  bat_runs: number;
  extra_runs: number;
  legal: boolean;
  wicket: boolean;
  free_hit: boolean;
  runs_after: number;
  wickets_after: number;
  legal_after: number;
  over_runs: number;
  over_closed: boolean;
  next_striker_id: string | null;
  next_non_striker_id: string | null;
  next_free_hit: boolean;
  phase: MatchPhase;
  occurred_at: Date;
  batting_team: string;
  bowling_team: string;
  target: number | null;
  result: MatchResult | null;
  line?: string | null;
}

/** One serialised ball. The string is shared by every socket that needs it. */
export interface BallFrame {
  seq: number;
  overClosed: boolean;
  cycleId: number;
  json: string;
}

const SELECT = `
  SELECT b.*, i.batting_team, i.bowling_team, i.target,
         c.names ->> b.striker_id AS striker,
         c.names ->> b.non_striker_id AS non_striker,
         c.names ->> b.bowler_id AS bowler,
         CASE WHEN b.phase = 'cycle_over' THEN c.result END AS result`;

const JOINS = `
    JOIN innings i USING (match_id, cycle_id, innings)
    JOIN cycles c USING (match_id, cycle_id)`;

/**
 * The only place a stored row becomes a public ball. Live fan-out, socket replay and HTTP
 * history all come through here, so a replayed ball is identical to the live one.
 */
function toEvent(matchId: string, row: BallRow): BallEvent {
  return {
    type: 'ball',
    matchId,
    cycleId: row.cycle_id,
    seq: row.seq,
    innings: row.innings,
    over: row.over_no,
    deliveryInOver: row.delivery_in_over,
    legal: row.legal,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    strikerId: row.striker_id,
    striker: row.striker,
    nonStrikerId: row.non_striker_id,
    nonStriker: row.non_striker,
    bowlerId: row.bowler_id,
    bowler: row.bowler,
    kind: row.kind,
    batRuns: row.bat_runs,
    extras: row.extra_runs,
    totalRuns: row.bat_runs + row.extra_runs,
    wicket: row.wicket,
    freeHit: row.free_hit,
    score: scoreOf(row.runs_after, row.wickets_after, row.legal_after),
    overRuns: row.over_runs,
    overClosed: row.over_closed,
    target: row.target,
    next: {
      strikerId: row.next_striker_id,
      nonStrikerId: row.next_non_striker_id,
      freeHit: row.next_free_hit,
    },
    phase: row.phase,
    result: row.result,
    openPrediction: openTarget({
      cycleId: row.cycle_id,
      innings: row.innings,
      phase: row.phase,
      over: { number: row.over_no },
    }),
    occurredAt: row.occurred_at.toISOString(),
  };
}

export const toFrame = (ball: BallEvent): BallFrame => ({
  seq: ball.seq,
  overClosed: ball.overClosed,
  cycleId: ball.cycleId,
  json: JSON.stringify(ball),
});

/** Balls from `from` to `to` inclusive, ascending, straight from the durable history. */
export async function readBalls(
  db: Queryable,
  matchId: string,
  from: number,
  to: number,
): Promise<BallEvent[]> {
  const { rows } = await db.query<BallRow>(
    `${SELECT} FROM balls b ${JOINS}
     WHERE b.match_id = $1 AND b.seq BETWEEN $2 AND $3 ORDER BY b.seq`,
    [matchId, from, to],
  );
  return rows.map((row) => toEvent(matchId, row));
}

/** The same balls with their commentary. A ball without an AI line gets its factual one. */
export async function readStoredBalls(
  db: Queryable,
  matchId: string,
  from: number,
  to: number,
): Promise<StoredBall[]> {
  const { rows } = await db.query<BallRow>(
    `${SELECT}, t.text AS line FROM balls b ${JOINS}
     LEFT JOIN commentary t ON t.match_id = b.match_id AND t.ball_seq = b.seq
     WHERE b.match_id = $1 AND b.seq BETWEEN $2 AND $3 ORDER BY b.seq`,
    [matchId, from, to],
  );
  return rows.map((row) => {
    const ball = toEvent(matchId, row);
    return {
      ...ball,
      commentary: row.line
        ? { text: row.line, source: 'ai' }
        : { text: describeBall(ball), source: 'feed' },
    };
  });
}

/** Every ball of one game, for rebuilding its scorecard. */
export async function readCycleBalls(
  db: Queryable,
  matchId: string,
  cycleId: number,
  throughSeq = Number.MAX_SAFE_INTEGER,
): Promise<BallEvent[]> {
  const { rows } = await db.query<BallRow>(
    `${SELECT} FROM balls b ${JOINS}
     WHERE b.match_id = $1 AND b.cycle_id = $2 AND b.seq <= $3 ORDER BY b.seq`,
    [matchId, cycleId, throughSeq],
  );
  return rows.map((row) => toEvent(matchId, row));
}

/** The latest committed seq, or null for an unknown match. */
export async function readHead(db: Queryable, matchId: string): Promise<number | null> {
  const { rows } = await db.query<{ last_seq: number }>(
    'SELECT last_seq FROM matches WHERE id = $1',
    [matchId],
  );
  return rows[0]?.last_seq ?? null;
}
