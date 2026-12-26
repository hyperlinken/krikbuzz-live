import type { InningsNumber } from '@krikbuzz/contracts';
import { BALLS_PER_INNINGS } from '@krikbuzz/contracts';
import { formatOvers, runRate } from '@krikbuzz/cricket';
import type { Queryable } from '../../db/pool.ts';
import type { Moment, ScoreFact } from './facts.ts';
import * as facts from './facts.ts';
import type { Query } from './intent.ts';

/** The sentence a fan reads and the typed facts it was built from. */
export interface Answer {
  text: string;
  facts: Record<string, unknown> | null;
}

export const REFUSAL =
  'I can’t answer that from the recorded deliveries. ' +
  'Try the top scorer, the score after an over, or the last wicket.';
export const UNKNOWN_PLAYER = 'I can’t find a player with that name in this match.';
export const WHICH_OVER = 'Which over do you mean? Ask about one between 1 and 20.';

const NOTHING_YET: Answer = { text: 'No ball has been bowled in this game yet.', facts: null };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const inInnings = (innings: InningsNumber | null) =>
  innings === null ? 'in this game' : `in innings ${innings}`;
const teamName = (moment: Moment, id: string) =>
  moment.teams.find((team) => team.id === id)?.name ?? id;

function describeScore(moment: Moment, score: ScoreFact): string {
  const line = `${score.runs}/${score.wickets}`;
  const overs = formatOvers(score.legalBalls);
  const team = teamName(moment, score.battingTeam);
  if (score.finished) return `${team} finished on ${line} after ${overs} overs.`;
  const chase = score.target === null ? '' : `, chasing ${score.target}`;
  return `${team} are ${line} after ${overs} overs${chase}.`;
}

function describeChase(moment: Moment, score: ScoreFact | null): Answer {
  if (!score || score.target === null) {
    const batting = score ? ` ${describeScore(moment, score)}` : '';
    return { text: `The chase has not started yet.${batting}`, facts: { chasing: false } };
  }
  const needed = Math.max(0, score.target - score.runs);
  const ballsLeft = BALLS_PER_INNINGS - score.legalBalls;
  const team = teamName(moment, score.battingTeam);
  const chaseFacts = { chasing: true, target: score.target, needed, ballsLeft };
  if (score.finished) {
    return {
      text: `The chase is over. ${describeScore(moment, score)} The target was ${score.target}.`,
      facts: chaseFacts,
    };
  }
  return {
    text: `${team} need ${count(needed, 'run')} from ${count(ballsLeft, 'ball')} to reach ${score.target}.`,
    facts: chaseFacts,
  };
}

/**
 * Runs the one stored query that fits and words its result. Every number in the text comes from
 * a typed fact read here. Nothing a model wrote can reach this function except the query itself.
 */
export async function answerQuery(db: Queryable, moment: Moment, query: Query): Promise<Answer> {
  if (moment.asOfSeq === 0) return NOTHING_YET;
  const { innings } = query;
  const current = innings ?? moment.innings;
  if (current > moment.innings) {
    return { text: 'The second innings has not started yet.', facts: { started: false } };
  }

  switch (query.intent) {
    case 'TOP_SCORER': {
      const leaders = await facts.topScorers(db, moment, innings);
      const runs = leaders[0]?.runs ?? 0;
      const names = leaders.map((leader) => leader.name);
      if (runs === 0) return { text: 'No batter has scored yet.', facts: { leaders: [], runs } };
      const text =
        names.length === 1
          ? `${names[0]} leads with ${count(runs, 'run')}.`
          : `${list(names)} are level at the top with ${count(runs, 'run')} each.`;
      return { text, facts: { leaders: names, runs } };
    }
    case 'PLAYER_RUNS': {
      if (!query.player) return { text: UNKNOWN_PLAYER, facts: null };
      const { name, id } = query.player;
      const player = await facts.playerRuns(db, moment, id);
      if (!player.batted)
        return { text: `${name} has not batted yet in this game.`, facts: { ...player } };
      const tally = `${count(player.runs, 'run')} from ${count(player.balls, 'ball')}`;
      const text = player.bowledBy
        ? `${name} made ${tally} before being bowled by ${player.bowledBy}.`
        : `${name} has ${tally} and is not out.`;
      return { text, facts: { ...player } };
    }
    case 'SCORE': {
      const score = await facts.scoreAt(db, moment, current);
      return score ? { text: describeScore(moment, score), facts: { ...score } } : NOTHING_YET;
    }
    case 'SCORE_AFTER_OVER': {
      const over = query.over ?? 0;
      const score = await facts.scoreAt(db, moment, current, over);
      if (!score) {
        return {
          text: `Over ${over} of innings ${current} has not been bowled yet.`,
          facts: { started: false },
        };
      }
      const line = `${score.runs}/${score.wickets}`;
      const overs = formatOvers(score.legalBalls);
      const team = teamName(moment, score.battingTeam);
      const text = score.overClosed
        ? `${team} were ${line} after over ${over}.`
        : `Over ${over} is still being bowled. ${team} are ${line} after ${overs} overs.`;
      return { text, facts: { ...score, overs } };
    }
    case 'RUN_RATE': {
      const score = await facts.scoreAt(db, moment, current);
      if (!score || score.legalBalls === 0) {
        return { text: 'There is no run rate until a legal ball is bowled.', facts: null };
      }
      const rate = runRate(score.runs, score.legalBalls);
      const needed = Math.max(0, (score.target ?? 0) - score.runs);
      const ballsLeft = BALLS_PER_INNINGS - score.legalBalls;
      const required =
        needed > 0 && ballsLeft > 0 && !score.finished ? (needed * 6) / ballsLeft : null;
      const text = `${teamName(moment, score.battingTeam)} are scoring at ${rate.toFixed(2)} an over.`;
      return {
        text: required === null ? text : `${text} They need ${required.toFixed(2)}.`,
        facts: { rate, required },
      };
    }
    case 'OVER_RUNS':
    case 'LAST_OVER': {
      const overs = await facts.overTotals(db, moment, current);
      const wanted =
        query.intent === 'OVER_RUNS'
          ? overs.find((over) => over.over === query.over)
          : (overs.findLast((over) => over.closed) ?? overs.at(-1));
      if (!wanted) {
        return {
          text: `Over ${query.over} of innings ${current} has not been bowled yet.`,
          facts: { started: false },
        };
      }
      const wicketNote = wanted.wickets > 0 ? ` and ${count(wanted.wickets, 'wicket')}` : '';
      const tally = `${count(wanted.runs, 'run')}${wicketNote}`;
      const text = wanted.closed
        ? `Over ${wanted.over} of innings ${current} went for ${tally}.`
        : `Over ${wanted.over} is still being bowled: ${tally} so far.`;
      return { text, facts: { ...wanted } };
    }
    case 'WICKETS': {
      const fallen = await facts.wickets(db, moment, current);
      const text =
        fallen.length === 0
          ? `No wicket has fallen in innings ${current}.`
          : `${count(fallen.length, 'wicket')} in innings ${current}: ${list(fallen.map((w) => w.batter))}.`;
      return { text, facts: { wickets: fallen.length, batters: fallen.map((w) => w.batter) } };
    }
    case 'LAST_WICKET': {
      const last = (await facts.wickets(db, moment, innings)).at(-1);
      if (!last) return { text: `No wicket has fallen ${inInnings(innings)}.`, facts: null };
      return {
        text: `${last.batter} was the last to go, bowled by ${last.bowler} at ${last.runs}/${last.wickets} after ${formatOvers(last.legalBalls)} overs.`,
        facts: { ...last },
      };
    }
    case 'TOP_BOWLER': {
      const tally = new Map<string, number>();
      for (const { bowler } of await facts.wickets(db, moment, innings)) {
        tally.set(bowler, (tally.get(bowler) ?? 0) + 1);
      }
      const most = Math.max(0, ...tally.values());
      const names = [...tally].filter(([, n]) => n === most).map(([name]) => name);
      if (most === 0) return { text: `No wicket has fallen ${inInnings(innings)}.`, facts: null };
      const verb = names.length === 1 ? 'leads' : 'lead';
      const each = names.length === 1 ? '' : ' each';
      return {
        text: `${list(names)} ${verb} the bowling with ${count(most, 'wicket')}${each}.`,
        facts: { leaders: names, wickets: most },
      };
    }
    case 'BOUNDARIES': {
      const { fours, sixes } = await facts.tallies(db, moment, innings);
      const parts = {
        four: count(fours, 'four'),
        six: count(sixes, 'six', 'sixes'),
        any: `${count(fours, 'four')} and ${count(sixes, 'six', 'sixes')}`,
      };
      const subject = parts[query.boundary];
      const single =
        query.boundary === 'four' ? fours === 1 : query.boundary === 'six' && sixes === 1;
      return {
        text: `There ${single ? 'has' : 'have'} been ${subject} ${inInnings(innings)}.`,
        facts: { fours, sixes },
      };
    }
    case 'EXTRAS': {
      const { extras, wides, noBalls } = await facts.tallies(db, moment, innings);
      const detail =
        extras === 0 ? '' : `: ${count(wides, 'wide')} and ${count(noBalls, 'no-ball')}`;
      return {
        text: `There ${extras === 1 ? 'has' : 'have'} been ${count(extras, 'extra')} ${inInnings(innings)}${detail}.`,
        facts: { extras, wides, noBalls },
      };
    }
    case 'CHASE':
      return describeChase(moment, await facts.scoreAt(db, moment, moment.innings));
    case 'CURRENT_BATTERS': {
      if (moment.phase !== 'live') {
        return { text: 'The innings has just ended, so nobody is batting.', facts: null };
      }
      const [striker, other] = await facts.batters(db, moment);
      if (!striker || !other) return NOTHING_YET;
      return {
        text: `${striker.name} (${striker.runs}) is on strike with ${other.name} (${other.runs}).`,
        facts: { batters: [striker, other] },
      };
    }
    case 'RESULT': {
      const last = await facts.lastResult(db, moment);
      if (last?.cycleId === moment.cycleId) {
        return { text: `${last.result.text}.`, facts: { ...last.result } };
      }
      const earlier = last ? ` In the previous game, ${last.result.text}.` : '';
      return {
        text: `This game is still being played.${earlier}`,
        facts: last ? { ...last.result } : null,
      };
    }
    default:
      return { text: REFUSAL, facts: null };
  }
}
