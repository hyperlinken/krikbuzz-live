import type {
  InningsSummary,
  MatchListItem,
  MatchResult,
  MatchSnapshot,
  Scorecard,
  ScorecardAt,
  Team,
} from '@krikbuzz/contracts';
import type { MatchState } from '@krikbuzz/cricket';
import { applyBall, openTarget, scoreOf } from '@krikbuzz/cricket';
import type { Pool, Queryable } from '../db/pool.ts';
import { SNAPSHOT_READ, withTransaction } from '../db/pool.ts';
import { UnknownMatchError } from './advance.ts';
import { readCycleBalls, readStoredBalls } from './balls.ts';

const RECENT_BALLS = 60;
/** Fans who arrive together share one snapshot. The socket replays whatever came after it. */
const SHARE_MS = 500;

async function rebuildCard(
  db: Queryable,
  matchId: string,
  cycleId: number,
  throughSeq: number,
): Promise<Scorecard | null> {
  const balls = await readCycleBalls(db, matchId, cycleId, throughSeq);
  return balls.reduce<Scorecard | null>((card, ball) => applyBall(card, ball), null);
}

export async function readSummaries(
  db: Queryable,
  matchId: string,
  fromCycle: number,
): Promise<InningsSummary[]> {
  const { rows } = await db.query<InningsSummary>(
    `SELECT cycle_id AS "cycleId", innings, through_seq AS "throughSeq", headline, highlights,
            source
     FROM summaries WHERE match_id = $1 AND cycle_id >= $2 ORDER BY cycle_id, innings`,
    [matchId, fromCycle],
  );
  return rows;
}

/** Settings the page needs in order to know what is normal here. */
export type Pace = Pick<MatchSnapshot, 'ballIntervalMs' | 'idlePauseMinutes'>;

/** Score, feed and prediction target as they stood at one instant, read in one transaction. */
function readSnapshot(pool: Pool, matchId: string, pace: Pace): Promise<MatchSnapshot> {
  return withTransaction(
    pool,
    async (client) => {
      const match = await client.query<{ last_seq: number; state: MatchState; teams: Team[] }>(
        `SELECT m.last_seq, m.state, c.teams
         FROM matches m JOIN cycles c ON c.match_id = m.id AND c.cycle_id = m.active_cycle
         WHERE m.id = $1`,
        [matchId],
      );
      const row = match.rows[0];
      if (!row) throw new UnknownMatchError(matchId);
      const { cycleId } = row.state;
      const previous = await client.query<{ result: MatchResult }>(
        `SELECT result FROM cycles
         WHERE match_id = $1 AND cycle_id = $2 AND status = 'complete'`,
        [matchId, cycleId - 1],
      );
      const text = previous.rows[0]?.result.text;
      return {
        matchId,
        lastSeq: row.last_seq,
        cycleId,
        teams: row.teams,
        scorecard: await rebuildCard(client, matchId, cycleId, row.last_seq),
        recentBalls: await readStoredBalls(
          client,
          matchId,
          Math.max(1, row.last_seq - RECENT_BALLS + 1),
          row.last_seq,
        ),
        openPrediction: openTarget(row.state),
        previousGame: text ? { cycleId: cycleId - 1, text } : null,
        summaries: await readSummaries(client, matchId, cycleId - 1),
        ...pace,
      };
    },
    SNAPSHOT_READ,
  );
}

/** Serves snapshots, collapsing a crowd of simultaneous first visits into one database read. */
export function createSnapshotReader(pool: Pool, pace: Pace) {
  const shared = new Map<string, Promise<MatchSnapshot>>();
  return (matchId: string): Promise<MatchSnapshot> => {
    const current = shared.get(matchId);
    if (current) return current;
    const reading = readSnapshot(pool, matchId, pace);
    shared.set(matchId, reading);
    setTimeout(() => shared.delete(matchId), SHARE_MS).unref();
    reading.catch(() => shared.delete(matchId));
    return reading;
  };
}

/** The card as it stood right after ball `seq`, rebuilt from the stored deliveries. */
export async function readScorecardAt(
  pool: Pool,
  matchId: string,
  seq?: number,
): Promise<ScorecardAt> {
  const { rows } = await pool.query<{ last_seq: number; cycle_id: number }>(
    `SELECT m.last_seq, COALESCE(b.cycle_id, m.active_cycle) AS cycle_id
     FROM matches m LEFT JOIN balls b ON b.match_id = m.id AND b.seq = LEAST($2, m.last_seq)
     WHERE m.id = $1`,
    [matchId, seq ?? Number.MAX_SAFE_INTEGER],
  );
  const row = rows[0];
  if (!row) throw new UnknownMatchError(matchId);
  const asOfSeq = Math.min(seq ?? row.last_seq, row.last_seq);
  return { asOfSeq, scorecard: await rebuildCard(pool, matchId, row.cycle_id, asOfSeq) };
}

export async function listMatches(db: Queryable): Promise<MatchListItem[]> {
  const { rows } = await db.query<{
    id: string;
    last_seq: number;
    state: MatchState;
    teams: Team[];
  }>(
    `SELECT m.id, m.last_seq, m.state, c.teams
     FROM matches m JOIN cycles c ON c.match_id = m.id AND c.cycle_id = m.active_cycle
     ORDER BY m.created_at, m.id`,
  );
  return rows.map(({ id, last_seq, state, teams }) => ({
    id,
    teams: teams.map((team) => ({ id: team.id, name: team.name, short: team.short })),
    cycleId: state.cycleId,
    innings: state.innings,
    battingTeam: state.battingTeam,
    score: scoreOf(state.runs, state.wickets, state.legalBalls),
    target: state.target,
    phase: state.phase,
    lastSeq: last_seq,
    currentOver: Math.max(1, state.over.number),
    openPrediction: openTarget(state),
  }));
}
