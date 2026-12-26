import type { InningsCard } from '@krikbuzz/contracts';
import { formatOvers, teamById, topScorers } from '@krikbuzz/cricket';
import { z } from 'zod';
import type { Prompt } from './model.ts';
import { fill, findProblem, words } from './template.ts';

/** A fact worth a highlight, with the values that may appear in it and a plain way to say it. */
interface Candidate {
  id: string;
  values: Record<string, string | number>;
  plain: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** Everything the innings offers, strongest first. The first three are the fallback summary. */
export function findHighlights(card: InningsCard): Candidate[] {
  const found: Candidate[] = [];
  const top = topScorers([card]);
  if (top) {
    found.push({
      id: 'TOP_SCORER',
      values: { player: list(top.names), runs: plural(top.runs, 'run') },
      plain: '{player} top-scored with {runs}.',
    });
  }
  const mostWickets = Math.max(0, ...card.bowlers.map((bowler) => bowler.wickets));
  if (mostWickets > 0) {
    const best = card.bowlers.filter((bowler) => bowler.wickets === mostWickets);
    found.push({
      id: 'TOP_BOWLER',
      values: { player: list(best.map((b) => b.name)), wickets: plural(mostWickets, 'wicket') },
      plain: best.length === 1 ? '{player} took {wickets}.' : '{player} took {wickets} each.',
    });
  }
  const bestOver = [...card.overs].sort((a, b) => b.runs - a.runs)[0];
  if (bestOver && bestOver.runs > 0) {
    found.push({
      id: 'BEST_OVER',
      values: { over: `Over ${bestOver.over}`, runs: plural(bestOver.runs, 'run') },
      plain: '{over} was the most productive, with {runs}.',
    });
  }
  const fours = card.batters.reduce((sum, batter) => sum + batter.fours, 0);
  const sixes = card.batters.reduce((sum, batter) => sum + batter.sixes, 0);
  if (fours + sixes > 0) {
    found.push({
      id: 'BOUNDARIES',
      values: { fours: plural(fours, 'four'), sixes: plural(sixes, 'six', 'sixes') },
      plain: 'The innings had {fours} and {sixes}.',
    });
  }
  // These three exist for every innings, however short, so there are always three to choose from.
  found.push(
    {
      id: 'TOTAL',
      values: {
        team: teamById(card.battingTeam).name,
        score: `${card.runs}/${card.wickets}`,
      },
      plain: '{team} finished on {score}.',
    },
    {
      id: 'DELIVERIES',
      values: { overs: `${formatOvers(card.legalBalls)} overs` },
      plain: 'The innings lasted {overs}.',
    },
    {
      id: 'EXTRAS',
      values: { extras: plural(card.wides + card.noBalls, 'extra') },
      plain: 'The bowlers gave away {extras}.',
    },
  );
  return found;
}

const VOCABULARY = new Set(
  words(
    'a an the this that was were is and with for from of to in on by as at it its had has have',
    'innings top-scored top scorer led leads the way finished ended closed made scored hit took',
    'claimed picked up best most productive biggest over bowling batting bowlers bowler batters',
    'batter gave away conceded went came each lasted side team total highlight key standout effort',
    'brought produced contributed added all out boundaries wickets runs wicket run',
  ),
);

const INSTRUCTIONS = `Choose the three most interesting facts from a finished cricket innings and phrase each one.
Return exactly three different ids from the list, best first. Write one short sentence for each.
Use every placeholder listed for a fact exactly as given, such as {player} or {runs}. Never write a digit, a name or a number word. Never compare, judge the match, or add anything that is not in the fact.
Use only these other words: ${[...VOCABULARY].join(' ')}`;

const SCHEMA = {
  type: 'object',
  properties: {
    highlights: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, line: { type: 'string' } },
        required: ['id', 'line'],
        additionalProperties: false,
      },
    },
  },
  required: ['highlights'],
  additionalProperties: false,
};

const reply = z.object({
  highlights: z.array(z.object({ id: z.string(), line: z.string() })).length(3),
});

export const summaryPrompt = (candidates: Candidate[]): Prompt => ({
  task: 'summary',
  instructions: INSTRUCTIONS,
  input: JSON.stringify(
    candidates.map(({ id, values, plain }) => ({
      id,
      placeholders: Object.keys(values).map((name) => `{${name}}`),
      example: plain,
    })),
  ),
  schema: SCHEMA,
  temperature: 0.4,
});

export const headline = (card: InningsCard): string =>
  `${teamById(card.battingTeam).name} ${card.runs}/${card.wickets} in ${formatOvers(card.legalBalls)} overs`;

export const plainHighlights = (candidates: Candidate[]): string[] =>
  candidates.slice(0, 3).map(({ plain, values }) => fill(plain, values));

/** Fills the chosen facts, or returns null unless all three are distinct, known and clean. */
export function checkHighlights(candidates: Candidate[], json: unknown): string[] | null {
  const chosen = reply.safeParse(json).data?.highlights;
  if (!chosen || new Set(chosen.map((item) => item.id)).size !== 3) return null;
  const lines: string[] = [];
  for (const { id, line } of chosen) {
    const candidate = candidates.find((entry) => entry.id === id);
    if (!candidate) return null;
    const placeholders = Object.keys(candidate.values);
    const problem = findProblem(line.trim(), {
      allowed: placeholders,
      required: placeholders,
      vocabulary: VOCABULARY,
      maxLength: 160,
    });
    if (problem) return null;
    lines.push(fill(line, candidate.values));
  }
  return lines;
}
