import type { InningsNumber, MatchPhase, MatchResult, Team } from '@krikbuzz/contracts';
import type { Queryable } from '../../db/pool.ts';
import { UnknownMatchError } from '../../match/advance.ts';

/**
 * The point in the match a question is answered from. It is fixed when the question arrives.
 * Balls are append-only, so every later read limited to `asOfSeq` sees exactly that moment, even
 * if the match moves on or a new game starts while the model is thinking.
 */
export interface Moment {
  matchId: string;
  cycleId: number;
  asOfSeq: number;
  innings: InningsNumber;
  phase: MatchPhase;
  teams: Team[];
  /** The side that batted in the first innings, once a ball has been bowled. */
  battingFirst: string | null;
}

export async function pinMoment(db: Queryable, matchId: string, atSeq?: number): Promise<Moment> {
  const { rows } = await db.query<{
    seq: number;
    cycle_id: number;
    innings: InningsNumber | null;
    phase: MatchPhase | null;
    teams: Team[];
    batting_first: string | null;
  }>(
    `SELECT COALESCE(b.seq, 0) AS seq, c.cycle_id, b.innings, b.phase, c.teams,
            i.batting_team AS batting_first
     FROM matches m
     LEFT JOIN balls b ON b.match_id = m.id AND b.seq = LEAST($2, m.last_seq)
     JOIN cycles c ON c.match_id = m.id AND c.cycle_id = COALESCE(b.cycle_id, m.active_cycle)
     LEFT JOIN innings i ON i.match_id = m.id AND i.cycle_id = b.cycle_id AND i.innings = 1
     WHERE m.id = $1`,
    [matchId, atSeq ?? Number.MAX_SAFE_INTEGER],
  );
  const row = rows[0];
  if (!row) throw new UnknownMatchError(matchId);
  return {
    matchId,
    cycleId: row.cycle_id,
    asOfSeq: row.seq,
    innings: row.innings ?? 1,
    phase: row.phase ?? 'live',
    teams: row.teams,
    battingFirst: row.batting_first,
  };
}

/** Rows of this game up to the pinned ball. `$4` narrows it to one innings when it is set. */
const SCOPE = `match_id = $1 AND cycle_id = $2 AND seq <= $3
  AND ($4::int IS NULL OR innings = $4)`;
const scope = (moment: Moment, innings: InningsNumber | null = null) => [
  moment.matchId,
  moment.cycleId,
  moment.asOfSeq,
  innings,
];
const NAME = (column: string) =>
  `(SELECT names ->> ${column} FROM cycles WHERE match_id = $1 AND cycle_id = $2)`;

/** Everyone level on the highest figure, so that a tie is reported as a tie. */
export function leaders<Row>(rows: Row[], figure: (row: Row) => number) {
  const best = Math.max(0, ...rows.map(figure));
  return { best, level: best === 0 ? [] : rows.filter((row) => figure(row) === best) };
}

export interface BatterFact {
  name: string;
  runs: number;
  fours: number;
  sixes: number;
}

/** What each batter who has faced a ball has made off the bat, highest first. */
export async function batterTotals(db: Queryable, moment: Moment, innings: InningsNumber | null) {
  const { rows } = await db.query<BatterFact>(
    `SELECT ${NAME('striker_id')} AS name, SUM(bat_runs)::int AS runs,
            COUNT(*) FILTER (WHERE bat_runs = 4)::int AS fours,
            COUNT(*) FILTER (WHERE bat_runs = 6)::int AS sixes
     FROM balls WHERE ${SCOPE} GROUP BY striker_id ORDER BY runs DESC, name`,
    scope(moment, innings),
  );
  return rows;
}

/** One player's game with the bat and with the ball. */
export interface PlayerFact {
  batted: boolean;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  bowledBy: string | null;
  /** Legal balls bowled, or null for a player who has not bowled. */
  legalBalls: number | null;
  wickets: number;
  conceded: number;
  extras: number;
}

export async function playerCard(
  db: Queryable,
  moment: Moment,
  playerId: string,
): Promise<PlayerFact> {
  const { rows } = await db.query<PlayerFact>(
    `SELECT COALESCE(bool_or($5 IN (striker_id, non_striker_id)
              OR next_striker_id = $5 OR next_non_striker_id = $5), false) AS batted,
            COALESCE(SUM(bat_runs) FILTER (WHERE striker_id = $5), 0)::int AS runs,
            COUNT(*) FILTER (WHERE striker_id = $5 AND kind <> 'wide')::int AS balls,
            COUNT(*) FILTER (WHERE striker_id = $5 AND bat_runs = 4)::int AS fours,
            COUNT(*) FILTER (WHERE striker_id = $5 AND bat_runs = 6)::int AS sixes,
            MAX(${NAME('bowler_id')}) FILTER (WHERE wicket AND striker_id = $5) AS "bowledBy",
            (SUM(legal::int) FILTER (WHERE bowler_id = $5))::int AS "legalBalls",
            COUNT(*) FILTER (WHERE bowler_id = $5 AND wicket)::int AS wickets,
            COALESCE(SUM(bat_runs + extra_runs) FILTER (WHERE bowler_id = $5), 0)::int AS conceded,
            COALESCE(SUM(extra_runs) FILTER (WHERE bowler_id = $5), 0)::int AS extras
     FROM balls WHERE ${SCOPE}`,
    [...scope(moment), playerId],
  );
  const [card] = rows;
  if (!card) throw new Error('An aggregate always returns a row');
  return card;
}

export interface ScoreFact {
  innings: InningsNumber;
  battingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  target: number | null;
  finished: boolean;
}

/** The score after the last ball of an innings, or of one of its overs, within the moment. */
export async function scoreAt(
  db: Queryable,
  moment: Moment,
  innings: InningsNumber,
  over: number | null = null,
): Promise<(ScoreFact & { overClosed: boolean; lastOver: number }) | null> {
  const { rows } = await db.query<{
    batting_team: string;
    runs_after: number;
    wickets_after: number;
    legal_after: number;
    target: number | null;
    phase: MatchPhase;
    over_closed: boolean;
    over_no: number;
  }>(
    `SELECT i.batting_team, b.runs_after, b.wickets_after, b.legal_after, i.target, b.phase,
            b.over_closed, b.over_no
     FROM balls b JOIN innings i USING (match_id, cycle_id, innings)
     WHERE ${SCOPE} AND ($5::int IS NULL OR b.over_no = $5) ORDER BY b.seq DESC LIMIT 1`,
    [...scope(moment, innings), over],
  );
  const row = rows[0];
  return row
    ? {
        innings,
        battingTeam: row.batting_team,
        runs: row.runs_after,
        wickets: row.wickets_after,
        legalBalls: row.legal_after,
        target: row.target,
        finished: row.phase !== 'live',
        overClosed: row.over_closed,
        lastOver: row.over_no,
      }
    : null;
}

export interface OverFact {
  innings: InningsNumber;
  over: number;
  bowler: string;
  runs: number;
  wickets: number;
  closed: boolean;
}

export async function overTotals(
  db: Queryable,
  moment: Moment,
  innings: InningsNumber | null,
): Promise<OverFact[]> {
  const { rows } = await db.query<OverFact>(
    `SELECT innings, over_no AS over, MAX(${NAME('bowler_id')}) AS bowler,
            SUM(bat_runs + extra_runs)::int AS runs,
            COUNT(*) FILTER (WHERE wicket)::int AS wickets, bool_or(over_closed) AS closed
     FROM balls WHERE ${SCOPE} GROUP BY innings, over_no ORDER BY innings, over_no`,
    scope(moment, innings),
  );
  return rows;
}

export interface WicketFact {
  innings: InningsNumber;
  batter: string;
  bowler: string;
  runs: number;
  wickets: number;
  legalBalls: number;
}

export async function wickets(
  db: Queryable,
  moment: Moment,
  innings: InningsNumber | null,
): Promise<WicketFact[]> {
  const { rows } = await db.query<WicketFact>(
    `SELECT innings, ${NAME('striker_id')} AS batter, ${NAME('bowler_id')} AS bowler,
            runs_after AS runs, wickets_after AS wickets, legal_after AS "legalBalls"
     FROM balls WHERE ${SCOPE} AND wicket ORDER BY seq`,
    scope(moment, innings),
  );
  return rows;
}

export interface TallyFact {
  fours: number;
  sixes: number;
  wides: number;
  noBalls: number;
  extras: number;
}

export async function tallies(
  db: Queryable,
  moment: Moment,
  innings: InningsNumber | null,
): Promise<TallyFact> {
  const { rows } = await db.query<TallyFact>(
    `SELECT COUNT(*) FILTER (WHERE bat_runs = 4)::int AS fours,
            COUNT(*) FILTER (WHERE bat_runs = 6)::int AS sixes,
            COUNT(*) FILTER (WHERE kind = 'wide')::int AS wides,
            COUNT(*) FILTER (WHERE kind = 'no_ball')::int AS "noBalls",
            COALESCE(SUM(extra_runs), 0)::int AS extras
     FROM balls WHERE ${SCOPE}`,
    scope(moment, innings),
  );
  return rows[0] ?? { fours: 0, sixes: 0, wides: 0, noBalls: 0, extras: 0 };
}

export interface MiddleFact {
  striker: string | null;
  strikerRuns: number;
  nonStriker: string | null;
  nonStrikerRuns: number;
  /** Whoever bowled the pinned ball, and whether that finished their over. */
  bowler: string;
  over: number;
  overClosed: boolean;
}

/** Who is in the middle after the pinned ball. */
export async function middle(db: Queryable, moment: Moment): Promise<MiddleFact | null> {
  const runs = (column: string) =>
    `(SELECT COALESCE(SUM(bat_runs), 0)::int FROM balls
      WHERE ${SCOPE} AND striker_id = last.${column})`;
  const { rows } = await db.query<MiddleFact>(
    `SELECT ${NAME('next_striker_id')} AS striker, ${runs('next_striker_id')} AS "strikerRuns",
            ${NAME('next_non_striker_id')} AS "nonStriker",
            ${runs('next_non_striker_id')} AS "nonStrikerRuns",
            ${NAME('bowler_id')} AS bowler, over_no AS over, over_closed AS "overClosed"
     FROM (SELECT * FROM balls WHERE ${SCOPE} ORDER BY seq DESC LIMIT 1) last`,
    scope(moment, moment.innings),
  );
  return rows[0] ?? null;
}

/** The latest finished game as of the moment. */
export async function lastResult(
  db: Queryable,
  moment: Moment,
): Promise<{ cycleId: number; result: MatchResult } | null> {
  const { rows } = await db.query<{ cycleId: number; result: MatchResult }>(
    `SELECT cycle_id AS "cycleId", result FROM cycles
     WHERE match_id = $1 AND status = 'complete' AND end_seq <= $2
     ORDER BY cycle_id DESC LIMIT 1`,
    [moment.matchId, moment.asOfSeq],
  );
  return rows[0] ?? null;
}
