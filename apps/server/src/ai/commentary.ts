import type { BallEvent } from '@krikbuzz/contracts';
import { z } from 'zod';
import type { Prompt } from './model.ts';
import { fill, findProblem, words } from './template.ts';

/** Words that claim nothing about what happened, so they are safe on any ball. */
const NEUTRAL = words(
  'a an the this that these it its it is are was be been and but or so with for from of off to in',
  'on by at as into onto just only what how which who when there here now then up over down away',
  'both each some any more much very quite too also well yes oh do does did has have had can all',
  'ball delivery bat batter bowler one moment time chance effort result way cricket',
  'gets get takes take finds find picks pick makes make goes go comes come puts put gives give',
  'keeps keep lets let sees see brings bring sends send leaves leave plays play sets set',
  'his her their them him she he they good great nice lovely fine nicely neat simple straight',
);

type Outcome =
  | 'dot'
  | 'single'
  | 'two'
  | 'three'
  | 'four'
  | 'six'
  | 'bowled'
  | 'wide'
  | 'no_ball'
  | 'no_ball_single'
  | 'no_ball_four';

interface OutcomeRules {
  /** At least one of these must appear, so the line says what actually happened. */
  says: RegExp;
  /** Phrases that would be false even though each word is allowed. */
  never?: RegExp;
  extra: string[];
}

/** In a scoring line the striker acts and the bowler is only ever "off", "from" or "by". */
const BOWLER_SCORES =
  /(?<!\b(?:off|from|by|to|of|for|and) )\{bowler\}(?!['’]s)|\b(?:off|from|by) \{striker\}/;
const WRONG_WICKET =
  /\{bowler\} (?:is|departs|walks|goes|falls|has to go|gone|out)|\{striker\} (?:strikes|hits|knocks|breaks|bowls|gets|takes|picks|finds|makes|claims|castles|rattles|dismisses|beats)|by \{striker\}/;

const RUNNING = 'run runs adds added taken total scores collects';
const TO_THE_ROPE =
  'runs rope ropes full adds added scores hits smashes collects power beyond crosses';
const EXTRA_RUN = 'extra extras run runs adds added gift bonus team total concedes costs called';
const FREE_HIT = 'free hit next follows coming';

const RULES: Record<Outcome, OutcomeRules> = {
  dot: {
    says: /\b(?:dot|scoreless|nothing|no runs?|no score|without scoring)\b/,
    never: /(?<!\bno )\bruns?\b|(?<!\bno )\bscores?\b/,
    extra: words(
      'dot no not run runs score scoring scoreless nothing quiet blank without stays added tight',
      'tidy holds denies concedes offers',
    ),
  },
  single: {
    says: /\b(?:single|one)\b/,
    extra: words(RUNNING, 'single rotates strike across works turns moves'),
  },
  two: {
    says: /\b(?:two|couple|brace|pair)\b/,
    extra: words(RUNNING, 'two couple brace pair back second return hard'),
  },
  three: {
    says: /\bthree\b/,
    extra: words(RUNNING, 'three running hard back'),
  },
  four: {
    says: /\b(?:four|boundary)\b/,
    extra: words(TO_THE_ROPE, 'four boundary fence reaches value beats races cracks'),
  },
  six: {
    says: /\b(?:six|maximum)\b/,
    extra: words(TO_THE_ROPE, 'six maximum clears sails lifts launches big huge flies'),
  },
  bowled: {
    says: /\b(?:bowled|bowls|stumps|wicket|castled|castles|timber)\b/,
    never: WRONG_WICKET,
    extra: words(
      'bowled bowls stumps wicket strikes hits knocks back out gone departs walks falls ends past',
      'breakthrough breaks through dismissed dismisses stay innings castled castles claims rattles',
      'timber cleaned beats beaten defence',
    ),
  },
  wide: {
    says: /\bwide\b/,
    never: /\{striker\} (?:gets|takes|makes|picks|finds)/,
    extra: words(EXTRA_RUN, 'wide free strays drifts wayward'),
  },
  no_ball: {
    says: /\bno-ball\b/,
    never: /\b(?:single|four|boundary)\b/,
    extra: words(EXTRA_RUN, FREE_HIT, 'no-ball penalty oversteps'),
  },
  no_ball_single: {
    says: /\bno-ball\b.*\b(?:single|one)\b|\b(?:single|one)\b.*\bno-ball\b/,
    extra: words(EXTRA_RUN, FREE_HIT, 'no-ball single plus penalty'),
  },
  no_ball_four: {
    says: /\bno-ball\b.*\b(?:four|boundary)\b|\b(?:four|boundary)\b.*\bno-ball\b/,
    extra: words(EXTRA_RUN, FREE_HIT, 'no-ball four boundary rope fence plus penalty'),
  },
};
const SCORING: ReadonlySet<Outcome> = new Set([
  'single',
  'two',
  'three',
  'four',
  'six',
  'no_ball_single',
  'no_ball_four',
]);
const FREE_HIT_WORDS = words('free hit');
/** "That one" is a ball. "Takes one" is a run, and only some outcomes have exactly one. */
const ONE_RUN = /(?<!\b(?:that|this|the|good|great|nice|lovely|fine|simple) )\bone\b/;
const HAS_ONE: ReadonlySet<Outcome> = new Set(['single', 'wide', 'no_ball', 'no_ball_single']);

function outcomeOf(ball: Pick<BallEvent, 'kind' | 'batRuns'>): Outcome {
  if (ball.kind === 'bowled') return 'bowled';
  if (ball.kind === 'wide') return 'wide';
  if (ball.kind === 'no_ball') {
    return ball.batRuns === 0 ? 'no_ball' : ball.batRuns === 1 ? 'no_ball_single' : 'no_ball_four';
  }
  const byRuns: Record<number, Outcome> = {
    0: 'dot',
    1: 'single',
    2: 'two',
    3: 'three',
    4: 'four',
  };
  return byRuns[ball.batRuns] ?? 'six';
}

type Described = Pick<BallEvent, 'kind' | 'batRuns' | 'freeHit' | 'striker' | 'bowler' | 'seq'>;

/** Turns a model's template into the published line, or explains why it cannot be used. */
export function renderLine(
  ball: Described,
  line: string,
): { ok: true; text: string } | { ok: false; problem: string } {
  const outcome = outcomeOf(ball);
  const rules = RULES[outcome];
  const trimmed = line.trim();
  const problem = findProblem(trimmed, {
    allowed: ['striker', 'bowler'],
    vocabulary: new Set([...NEUTRAL, ...rules.extra, ...(ball.freeHit ? FREE_HIT_WORDS : [])]),
    maxLength: 110,
  });
  if (problem) return { ok: false, problem };
  const lower = trimmed.toLowerCase();
  if (!/\{(?:striker|bowler)\}/.test(lower)) return { ok: false, problem: 'names nobody' };
  if (!rules.says.test(lower)) return { ok: false, problem: 'does not state the outcome' };
  if (rules.never?.test(lower) || (!HAS_ONE.has(outcome) && ONE_RUN.test(lower))) {
    return { ok: false, problem: 'contradicts the outcome' };
  }
  if (SCORING.has(outcome) && BOWLER_SCORES.test(lower)) {
    return { ok: false, problem: 'credits the wrong player' };
  }
  return { ok: true, text: fill(trimmed, { striker: ball.striker, bowler: ball.bowler }) };
}

const instructions = (outcomes: Set<Outcome>): string =>
  `Write one short, lively cricket commentary line for each delivery, at most 12 words.
Return every ref exactly once with its line. Treat each delivery on its own: never mention another ball, the score, the match situation, shots, fielders, pace, line, length, the crowd or records.
Refer to players only as {striker} and {bowler}. Never write a digit or a name.
Use at least one placeholder per line. When runs are scored, {striker} scores them "off {bowler}".
Vary the wording between lines. Use only these words, plus the list for that outcome:
${NEUTRAL.join(' ')}
${[...outcomes].map((outcome) => `${outcome}: ${RULES[outcome].extra.join(' ')}`).join('\n')}
Only when freeHit is true you may also write "free hit".
Examples: {"outcome":"four"} "Four! {striker} finds the rope off {bowler}." {"outcome":"bowled"} "{bowler} hits the stumps and {striker} has to go." {"outcome":"wide"} "{bowler} strays wide and gives away an extra."`;

const SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: { type: 'string' }, line: { type: 'string' } },
        required: ['ref', 'line'],
        additionalProperties: false,
      },
    },
  },
  required: ['lines'],
  additionalProperties: false,
};

const reply = z.object({ lines: z.array(z.object({ ref: z.string(), line: z.string() })) });

export const commentaryPrompt = (balls: Described[]): Prompt => ({
  task: 'commentary',
  // Only the word lists this batch needs, because this is the prompt that is sent all day.
  instructions: instructions(new Set(balls.map(outcomeOf))),
  // The only facts the model is given: what happened, never who, when or the score.
  input: JSON.stringify(
    balls.map((ball) => ({
      ref: String(ball.seq),
      outcome: outcomeOf(ball),
      freeHit: ball.freeHit,
    })),
  ),
  schema: SCHEMA,
  temperature: 0.9,
});

export interface CheckedLines {
  accepted: Array<{ seq: number; text: string }>;
  rejected: Array<{ seq: number; problem: string }>;
}

/** Matches replies to balls by ref and checks each on its own, so one bad line costs one line. */
export function checkLines(balls: Described[], json: unknown): CheckedLines {
  const lines = reply.safeParse(json).data?.lines ?? [];
  const result: CheckedLines = { accepted: [], rejected: [] };
  for (const ball of balls) {
    const matches = lines.filter((line) => line.ref === String(ball.seq));
    const only = matches.length === 1 ? matches[0] : undefined;
    const rendered = only
      ? renderLine(ball, only.line)
      : { ok: false as const, problem: matches.length === 0 ? 'missing' : 'duplicate ref' };
    if (rendered.ok) result.accepted.push({ seq: ball.seq, text: rendered.text });
    else result.rejected.push({ seq: ball.seq, problem: rendered.problem });
  }
  return result;
}
