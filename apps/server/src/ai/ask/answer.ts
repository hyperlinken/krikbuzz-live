import type { InningsNumber } from '@krikbuzz/contracts';
import { BALLS_PER_INNINGS } from '@krikbuzz/contracts';
import { formatOvers, runRate } from '@krikbuzz/cricket';
import type { Queryable } from '../../db/pool.ts';
import type { Moment, OverFact, PlayerFact, ScoreFact } from './facts.ts';
import * as facts from './facts.ts';
import type { Intent, Query } from './intent.ts';

/** The sentence a fan reads and the typed facts it was built from. */
export interface Answer {
  text: string;
  facts: Record<string, unknown> | null;
}

export const REFUSAL =
  'I can’t answer that from the recorded deliveries. ' +
  'Try the top scorer, the score after an over, or the last wicket.';
export const UNKNOWN_NAME = 'I can’t find that name in this match. The scorecard lists both teams.';
export const WHICH_OVER = 'Which over do you mean? Ask about one between 1 and 20.';

const NOTHING_YET: Answer = { text: 'No ball has been bowled in this game yet.', facts: null };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const oneOrMore = <T>(names: string[], one: T, many: T) => (names.length === 1 ? one : many);
const teamName = (moment: Moment, id: string) =>
  moment.teams.find((team) => team.id === id)?.name ?? id;

/** The name of the side batting, or bowling, in an innings. */
function side(moment: Moment, innings: InningsNumber, doing: 'batting' | 'bowling'): string {
  const battedFirst = (innings === 1) === (doing === 'batting');
  const found = moment.teams.find((team) => (team.id === moment.battingFirst) === battedFirst);
  return found?.name ?? '';
}

/** These answers name the side they are about, so they need no innings. */
const WHOLE_GAME: ReadonlySet<Intent> = new Set(['CHASE', 'CURRENT_PLAYERS', 'RESULT']);

/** The innings a question limits itself to. A side means the one it batted in, or bowled in. */
function inningsAsked(moment: Moment, { intent, innings, team, focus }: Query) {
  if (!team || WHOLE_GAME.has(intent)) return innings;
  const bowling = intent === 'TOP_BOWLER' || focus === 'ball';
  return (team.id === moment.battingFirst) === bowling ? 2 : 1;
}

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

/** A player's batting, bowling or both, whichever the question is about and has happened. */
function describePlayer(name: string, card: PlayerFact, focus: Query['focus']): string {
  const tally = `${count(card.runs, 'run')} from ${count(card.balls, 'ball')}`;
  const batting = !card.batted
    ? `${name} has not batted yet in this game.`
    : card.bowledBy
      ? `${name} made ${tally} before being bowled by ${card.bowledBy}.`
      : `${name} has ${tally} and is not out.`;
  if (card.legalBalls === null || focus === 'bat') return batting;
  const extras = card.extras > 0 ? `, including ${count(card.extras, 'extra')}` : '';
  const bowling = `${name} has ${count(card.wickets, 'wicket')} for ${count(card.conceded, 'run')} from ${formatOvers(card.legalBalls)} overs${extras}.`;
  return focus === 'ball' ? bowling : `${batting} ${bowling}`;
}

function describeBoundaries(boundary: Query['boundary'], fours: number, sixes: number): string {
  if (boundary === 'four') return count(fours, 'four');
  if (boundary === 'six') return count(sixes, 'six', 'sixes');
  return `${count(fours, 'four')} and ${count(sixes, 'six', 'sixes')}`;
}

/** Runs and wickets from one over or several. */
function describeOvers(overs: OverFact[]): string {
  const runs = overs.reduce((sum, over) => sum + over.runs, 0);
  const wickets = overs.reduce((sum, over) => sum + over.wickets, 0);
  return `${count(runs, 'run')}${wickets > 0 ? ` and ${count(wickets, 'wicket')}` : ''}`;
}

/** Answers about these people stand on their own even if the question also names a player. */
const ABOUT_THE_BEST: ReadonlySet<Intent> = new Set([
  'TOP_SCORER',
  'TOP_HITTER',
  'TOP_BOWLER',
  'BEST_OVER',
  'CHASE',
  'RESULT',
]);

async function answerAboutPlayers(db: Queryable, moment: Moment, query: Query): Promise<Answer> {
  // "How many wickets does Noor have?" is about bowling even though no word in it says so.
  const focus = query.focus ?? (query.intent === 'WICKETS' ? 'ball' : null);
  const cards = await Promise.all(
    query.players.map(async ({ id, name }) => ({
      name,
      ...(await facts.playerCard(db, moment, id)),
    })),
  );
  const lines = cards.map((card) =>
    query.intent === 'BOUNDARIES'
      ? `${card.name} has hit ${describeBoundaries(query.boundary, card.fours, card.sixes)}.`
      : describePlayer(card.name, card, focus),
  );
  return { text: lines.join(' '), facts: { players: cards } };
}

/**
 * Runs the one stored query that fits and words its result. Every number in the text comes from
 * a typed fact read here. Nothing a model wrote can reach this function except the query itself.
 */
export async function answerQuery(db: Queryable, moment: Moment, query: Query): Promise<Answer> {
  if (moment.asOfSeq === 0) return NOTHING_YET;
  if (query.players.length > 0 && !ABOUT_THE_BEST.has(query.intent)) {
    return answerAboutPlayers(db, moment, query);
  }
  const innings = inningsAsked(moment, query);
  const current = innings ?? moment.innings;
  if (current > moment.innings) {
    const text = query.team
      ? `${query.team.name} have not ${query.team.id === moment.battingFirst ? 'bowled' : 'batted'} yet in this game.`
      : 'The second innings has not started yet.';
    return { text, facts: { started: false } };
  }
  const batting = side(moment, current, 'batting');
  const bowling = side(moment, current, 'bowling');
  const forSide = innings === null ? '' : ` for ${batting}`;
  const noWicket = `No wicket has fallen ${innings === null ? 'in this game' : `in innings ${innings}`}.`;

  switch (query.intent) {
    case 'TOP_SCORER': {
      const totals = await facts.batterTotals(db, moment, innings);
      const { best, level } = facts.leaders(totals, (batter) => batter.runs);
      const names = level.map((batter) => batter.name);
      const text =
        names.length === 0
          ? 'No batter has scored yet.'
          : names.length === 1
            ? `${names[0]} leads${forSide} with ${count(best, 'run')}.`
            : `${list(names)} are level at the top${forSide} with ${count(best, 'run')} each.`;
      return { text, facts: { leaders: names, runs: best } };
    }
    case 'TOP_HITTER': {
      const { boundary } = query;
      const totals = await facts.batterTotals(db, moment, innings);
      const { best, level } = facts.leaders(
        totals,
        ({ fours, sixes }) => (boundary === 'six' ? 0 : fours) + (boundary === 'four' ? 0 : sixes),
      );
      const names = level.map((batter) => batter.name);
      const [one, many] = {
        four: ['four', 'fours'],
        six: ['six', 'sixes'],
        any: ['boundary', 'boundaries'],
      }[boundary];
      const text =
        names.length === 0
          ? `Nobody has hit a ${one} yet.`
          : `${list(names)} ${oneOrMore(names, 'has', 'have')} hit the most ${many}${forSide}: ${best}${oneOrMore(names, '', ' each')}.`;
      return { text, facts: { leaders: names, hits: best } };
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
      const text = score.overClosed
        ? `${batting} were ${line} after over ${over}.`
        : `Over ${over} is still being bowled. ${batting} are ${line} after ${overs} overs.`;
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
      const verb = score.finished ? 'scored' : 'are scoring';
      const text = `${batting} ${verb} at ${rate.toFixed(2)} an over.`;
      return {
        text: required === null ? text : `${text} They need ${required.toFixed(2)}.`,
        facts: { rate, required },
      };
    }
    case 'OVER_RUNS':
    case 'LAST_OVER': {
      const overs = await facts.overTotals(db, moment, current);
      const finished = overs.filter((over) => over.closed);
      if (query.intent === 'LAST_OVER' && (query.over ?? 1) > 1 && finished.length > 1) {
        const recent = finished.slice(-(query.over ?? 1));
        const which = `The last ${count(recent.length, 'complete over')} of innings ${current}`;
        return { text: `${which} went for ${describeOvers(recent)}.`, facts: { overs: recent } };
      }
      const wanted =
        query.intent === 'OVER_RUNS'
          ? overs.find((over) => over.over === query.over)
          : query.over === 0
            ? overs.at(-1)
            : (finished.at(-1) ?? overs.at(-1));
      if (!wanted) {
        return {
          text: `Over ${query.over} of innings ${current} has not been bowled yet.`,
          facts: { started: false },
        };
      }
      const text = wanted.closed
        ? `Over ${wanted.over} of innings ${current}, bowled by ${wanted.bowler}, went for ${describeOvers([wanted])}.`
        : `Over ${wanted.over} is still being bowled by ${wanted.bowler}: ${describeOvers([wanted])} so far.`;
      return { text, facts: { ...wanted } };
    }
    case 'BEST_OVER': {
      const overs = await facts.overTotals(db, moment, innings);
      const { best, level } = facts.leaders(overs, (over) => over.runs);
      if (best === 0) return { text: 'No runs have been scored yet.', facts: { runs: 0 } };
      const which = level.map((over) => `over ${over.over} of innings ${over.innings}`);
      return {
        text: `The most runs in one over is ${best}, in ${list(which)}.`,
        facts: { runs: best, overs: level },
      };
    }
    case 'WICKETS': {
      const fallen = (await facts.wickets(db, moment, current)).map((wicket) => wicket.batter);
      const text =
        fallen.length === 0
          ? `${batting} have not lost a wicket yet.`
          : `${batting} have lost ${count(fallen.length, 'wicket')}: ${list(fallen)}.`;
      return { text, facts: { wickets: fallen.length, batters: fallen } };
    }
    case 'LAST_WICKET': {
      const last = (await facts.wickets(db, moment, innings)).at(-1);
      if (!last) return { text: noWicket, facts: null };
      return {
        text: `${last.batter} was the last to go, bowled by ${last.bowler} at ${last.runs}/${last.wickets} after ${formatOvers(last.legalBalls)} overs.`,
        facts: { ...last },
      };
    }
    case 'TOP_BOWLER': {
      const byBowler = Map.groupBy(
        await facts.wickets(db, moment, innings),
        (wicket) => wicket.bowler,
      );
      const { best, level } = facts.leaders([...byBowler], ([, wickets]) => wickets.length);
      const names = level.map(([name]) => name);
      if (names.length === 0) return { text: noWicket, facts: null };
      const whose = innings === null ? 'the' : `the ${bowling}`;
      return {
        text: `${list(names)} ${oneOrMore(names, 'leads', 'lead')} ${whose} bowling with ${count(best, 'wicket')}${oneOrMore(names, '', ' each')}.`,
        facts: { leaders: names, wickets: best },
      };
    }
    case 'BOUNDARIES': {
      const { fours, sixes } = await facts.tallies(db, moment, innings);
      const hits = describeBoundaries(query.boundary, fours, sixes);
      const text = innings === null ? `This game has had ${hits}.` : `${batting} have hit ${hits}.`;
      return { text, facts: { fours, sixes } };
    }
    case 'EXTRAS': {
      const { extras, wides, noBalls } = await facts.tallies(db, moment, innings);
      const total = count(extras, 'extra');
      const detail =
        extras === 0 ? '' : `: ${count(wides, 'wide')} and ${count(noBalls, 'no-ball')}`;
      const text =
        innings === null ? `This game has had ${total}` : `${bowling} have given away ${total}`;
      return { text: `${text}${detail}.`, facts: { extras, wides, noBalls } };
    }
    case 'CHASE':
      return describeChase(moment, await facts.scoreAt(db, moment, moment.innings));
    case 'CURRENT_PLAYERS': {
      const now = await facts.middle(db, moment);
      if (!now?.striker || !now.nonStriker || moment.phase !== 'live') {
        return { text: 'The innings has just ended, so nobody is batting.', facts: null };
      }
      const team = side(moment, moment.innings, 'batting');
      const pair = `${now.striker} (${now.strikerRuns}) is on strike with ${now.nonStriker} (${now.nonStrikerRuns}) for ${team}.`;
      const bowler = now.overClosed
        ? `${now.bowler} has just finished over ${now.over}.`
        : `${now.bowler} is bowling over ${now.over}.`;
      return { text: `${pair} ${bowler}`, facts: { ...now } };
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
