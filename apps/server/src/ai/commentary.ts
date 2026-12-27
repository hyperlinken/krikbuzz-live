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
  'gets get grabs earns takes take finds find picks pick makes make goes go comes come puts put gives give',
  'delivers deliver keeps keep lets let sees see brings bring sends send leaves leave plays play sets set',
  'his her their them him she he they good great nice lovely fine nicely neat simple straight',
);

/** A commentator's exclamations. They are about the moment, so they are true of any ball. */
const EXCLAMATIONS = words(
  'wow whoa ooh ouch oops bravo look watch listen fantastic brilliant superb amazing incredible',
  'spectacular unbelievable exciting stunning wonderful marvellous drama magic terrific',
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
  /** What the model is told happened, spelled the way a line should spell it. */
  label?: string;
  /** At least one of these must appear, so the line says what actually happened. */
  says: RegExp;
  /** The same demand in words, for the model. */
  must: string;
  /** Lines in the wanted style. A test holds them to the same rules as the model's own. */
  examples: string[];
  /** Phrases that would be false even though each word is allowed. */
  never?: RegExp;
  extra: string[];
}

/** In a scoring line the striker acts and the bowler is only ever "off", "from" or "by". */
const BOWLER_SCORES =
  /(?<!\b(?:off|from|by|to|of|for) )\{bowler\}(?!['’]s| oversteps[,.!]?(?: and| but| as)?(?: (?:a |the )?no-ball[^{]*)? \{striker\}| (?:concedes|gives|gives away|delivers|sends) (?:a |the )no-ball\b)|\boff \{striker\}|\b(?:from|by) \{striker\}(?! off \{bowler\})/;
const WRONG_WICKET =
  /\{bowler\} (?:is|departs|walks|goes|falls|has to go|gone|out)|\{striker\} (?:strikes|hits|knocks|breaks|bowls|gets|takes|picks|finds|makes|claims|castles|rattles|dismisses|beats)|by \{striker\}/;

/** Extras go to the team, so no line may hand them to the batter. */
const EXTRA_TO_STRIKER =
  /\b(?:extras?|runs?|penalty|gift|bonus) (?:to|for) \{striker\}|\{striker\} (?:gets|takes|makes|picks|finds|collects|scores) (?:an? |the )?(?:extras?|runs?|penalty|gift|bonus|wide)/;
/** Allowed words in an order nobody would say. */
const CLUMSY =
  /\ban extras\b|\{striker\} bowled\b|\bbowls \{striker\} (?!out\b|for\b|and\b)\w|\}'?s? free hit\b|\b(?:wide|no-ball) (?:drifts|strays|oversteps)\b/;

/** Models sometimes drop the braces. "Striker" can only mean the striker, so they are put back. */
const withPlaceholders = (line: string): string =>
  ['striker', 'bowler'].reduce(
    (text, role) =>
      text.includes(`{${role}}`)
        ? text
        : text.replace(new RegExp(`(?<!\\{)\\b(?:the )?${role}\\b(?!\\})`, 'i'), `{${role}}`),
    line,
  );

/** Puts back an article the model left out. It changes no fact, and saves asking again. */
const withArticles = (line: string): string =>
  line
    .replace(/\b(off|on|from) (no-ball|free hit)\b/gi, '$1 the $2')
    .replace(
      /\b(takes|scores|hits|adds|smashes|gets|makes|grabs|gives|concedes|delivers|bowls) (single|boundary|maximum|couple|dot|wide|no-ball|extra)\b/gi,
      (_, verb: string, noun: string) => `${verb} ${noun === 'extra' ? 'an' : 'a'} ${noun}`,
    );

/** Scoring "off the free hit" is true only of the free hit itself, not of the no-ball before it. */
const ON_THE_FREE_HIT = /\b(?:off|on|from|with) (?:the|a|this|that) free hit\b/;

const RUNNING = 'run runs adds added taken total scores collects';
const TO_THE_ROPE =
  'runs rope ropes full adds added scores hits smashes collects power beyond crosses';
const EXTRA_RUN = 'extra run adds added gift bonus gains team total concedes costs called';
const FREE_HIT = 'free hit next follows coming incoming';

const RULES: Record<Outcome, OutcomeRules> = {
  dot: {
    must: '"dot", "nothing" or "no run"',
    examples: [
      '{bowler} gives {striker} nothing.',
      'Tight from {bowler}, no run there.',
      'Dot ball! {striker} stays quiet.',
      'Nothing there for {striker}, {bowler} holds on.',
    ],
    says: /\b(?:dot|scoreless|nothing|no runs?|no score|without scoring)\b/,
    never: /\bbowls \{striker\}|(?<!\bno )\bruns?\b|(?<!\bno )\bscores?\b/,
    extra: words(
      'dot bowls no not run runs score scoring scoreless nothing quiet blank without stays added tight',
      'tidy holds denies concedes offers watches faces',
    ),
  },
  single: {
    must: '"single" or "one"',
    examples: [
      '{striker} works it away off {bowler} for a single.',
      'Just the one, and {striker} rotates the strike.',
      'A simple single, and {striker} is across.',
      '{striker} steals a single off {bowler}.',
    ],
    says: /\b(?:single|one)\b/,
    extra: words(RUNNING, 'single rotates strike across works turns moves steals snatches pinches'),
  },
  two: {
    must: '"two", "couple" or "pair"',
    examples: [
      '{striker} runs hard and comes back for two.',
      'That brings {striker} a couple off {bowler}.',
      'Back for the second! Two to {striker}.',
      '{striker} finds a couple, and that is good running.',
    ],
    says: /\b(?:two|couple|brace|pair)\b/,
    extra: words(RUNNING, 'two couple brace pair back second return hard running'),
  },
  three: {
    must: '"three"',
    examples: [
      'Great running! {striker} comes back for three.',
      '{striker} takes three off {bowler}.',
      'Three! {striker} keeps running hard.',
      '{striker} sends it away and they run three.',
    ],
    says: /\bthree\b/,
    extra: words(RUNNING, 'three running hard back'),
  },
  four: {
    must: '"four" or "boundary"',
    examples: [
      'Four! {striker} finds the rope off {bowler}.',
      '{striker} cracks it away, and it races to the boundary.',
      'Brilliant! {striker} beats them all for four.',
      'That is four all the way off {bowler}.',
    ],
    says: /\b(?:four|boundary)\b/,
    extra: words(TO_THE_ROPE, 'four boundary fence reaches value beats races racing cracks'),
  },
  six: {
    must: '"six" or "maximum"',
    examples: [
      'Huge! {striker} launches it over the rope for six.',
      'That sails away, a maximum for {striker}!',
      'Wow! {striker} clears the rope off {bowler} for six.',
      'Up it goes, and {striker} has a big six.',
    ],
    says: /\b(?:six|maximum)\b/,
    extra: words(
      TO_THE_ROPE,
      'six maximum clears cleared sails sailing soars lifts launches big huge massive flies',
    ),
  },
  bowled: {
    must: '"bowled", "stumps" or "wicket"',
    examples: [
      'Bowled! {bowler} hits the stumps and {striker} has to go.',
      '{bowler} breaks through, and {striker} is bowled.',
      'Drama! {bowler} rattles the stumps, {striker} departs.',
      'What a moment for {bowler}, {striker} is bowled.',
    ],
    says: /\b(?:bowled|bowls|stumps|wicket|castled|castles|timber)\b/,
    never: WRONG_WICKET,
    extra: words(
      'bowled bowls stumps wicket strikes hits knocks back out gone departs walks falls ends past',
      'breakthrough breaks through dismissed dismisses stay innings castled castles claims rattles',
      'timber cleaned beats beaten defence rattled crash',
    ),
  },
  wide: {
    must: '"wide", and name {bowler}',
    examples: [
      '{bowler} strays wide and gives away an extra.',
      'Wide from {bowler}, a gift for the team.',
      '{bowler} drifts too wide, and that costs a run.',
      'That one from {bowler} is called wide.',
    ],
    says: /\bwide\b/,
    never: new RegExp(`${EXTRA_TO_STRIKER.source}|\\boff \\{`),
    extra: words(EXTRA_RUN, 'wide free strays drifts wayward'),
  },
  no_ball: {
    label: 'no-ball',
    must: '"no-ball", and name {bowler}',
    examples: [
      '{bowler} oversteps, no-ball, and a free hit follows.',
      'No-ball from {bowler}, and that costs an extra.',
      '{bowler} oversteps! No-ball, free hit coming.',
      'That is a no-ball from {bowler}, and a free hit is next.',
    ],
    says: /\bno-ball\b/,
    never: new RegExp(`${EXTRA_TO_STRIKER.source}|\\b(?:single|four|boundary)\\b|\\boff \\{`),
    extra: words(EXTRA_RUN, FREE_HIT, 'no-ball penalty oversteps awarded granted'),
  },
  no_ball_single: {
    label: 'no-ball and a single',
    must: '"no-ball" and "single"',
    examples: [
      '{bowler} oversteps, and {striker} takes a single off the no-ball.',
      'No-ball from {bowler}, plus a single for {striker}.',
      '{bowler} oversteps, and {striker} adds a single to the no-ball.',
      'No-ball called, and {striker} gets a single off {bowler}.',
    ],
    says: /\bno-ball\b.*\b(?:single|one)\b|\b(?:single|one)\b.*\bno-ball\b/,
    extra: words(EXTRA_RUN, FREE_HIT, 'no-ball single plus penalty oversteps hits scores awarded'),
  },
  no_ball_four: {
    label: 'no-ball and a four',
    must: '"no-ball" and "four"',
    examples: [
      '{bowler} oversteps, and {striker} hits the no-ball for four.',
      'No-ball from {bowler}, and {striker} finds the rope for four.',
      'No-ball, and {striker} smashes it to the boundary off {bowler}.',
      'No-ball and four! {striker} puts it away to the fence.',
    ],
    says: /\bno-ball\b.*\b(?:four|boundary)\b|\b(?:four|boundary)\b.*\bno-ball\b/,
    extra: words(
      EXTRA_RUN,
      FREE_HIT,
      'no-ball four boundary rope fence plus penalty oversteps hits scores smashes',
    ),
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

/** The style examples with a ball each one fits, so a test can hold them to the rules. */
export const STYLE_EXAMPLES = Object.entries(RULES).flatMap(([outcome, { examples }]) =>
  examples.map((line) => ({ outcome: outcome as Outcome, line })),
);

/** Turns a model's template into the published line, or explains why it cannot be used. */
export function renderLine(
  ball: Described,
  line: string,
): { ok: true; text: string } | { ok: false; problem: string } {
  const outcome = outcomeOf(ball);
  const rules = RULES[outcome];
  const trimmed = withArticles(withPlaceholders(line.trim()));
  const problem = findProblem(trimmed, {
    allowed: ['striker', 'bowler'],
    vocabulary: new Set([
      ...NEUTRAL,
      ...EXCLAMATIONS,
      ...rules.extra,
      ...(ball.freeHit ? FREE_HIT_WORDS : []),
    ]),
    maxLength: 110,
  });
  if (problem) return { ok: false, problem };
  const lower = trimmed.toLowerCase();
  if (!/\{(?:striker|bowler)\}/.test(lower)) return { ok: false, problem: 'names nobody' };
  if (lower.split('{striker}').length > 2 || lower.split('{bowler}').length > 2) {
    return { ok: false, problem: 'names somebody twice' };
  }
  if (CLUMSY.test(lower)) return { ok: false, problem: 'clumsy' };
  if (!rules.says.test(lower)) return { ok: false, problem: 'does not state the outcome' };
  if (!ball.freeHit && ON_THE_FREE_HIT.test(lower)) {
    return { ok: false, problem: 'contradicts the outcome' };
  }
  if (rules.never?.test(lower) || (!HAS_ONE.has(outcome) && ONE_RUN.test(lower))) {
    return { ok: false, problem: 'contradicts the outcome' };
  }
  if (SCORING.has(outcome) && BOWLER_SCORES.test(lower)) {
    return { ok: false, problem: 'credits the wrong player' };
  }
  const text = fill(trimmed, { striker: ball.striker, bowler: ball.bowler });
  return { ok: true, text: /[.!]$/.test(text) ? text : `${text}.` };
}

const labelOf = (outcome: Outcome): string => RULES[outcome].label ?? outcome;

/**
 * What one outcome may say, with as many good lines as there are balls of that kind, up to three.
 * They change from batch to batch: a model stays close to what it is shown, so the same examples
 * would make every four read the same.
 */
function describeOutcome(outcome: Outcome, balls: number, turn: number): string {
  const { must, extra, examples } = RULES[outcome];
  const shown = Array.from(
    { length: Math.min(balls, 3) },
    (_, index) => `"${examples[(turn + index) % examples.length]}"`,
  );
  return `${labelOf(outcome)}: must say ${must}. Extra words: ${extra.join(' ')}. Good: ${shown.join(' ')}`;
}

const instructions = (balls: Described[]): string => {
  const kinds = Map.groupBy(balls, outcomeOf);
  // The second part keeps batches of a round size from always landing on the same examples.
  const first = balls[0]?.seq ?? 0;
  const turn = first + Math.floor(first / 16);
  return `Write one short, lively cricket commentary line for each delivery, at most 12 words, as a natural sentence.
Return every ref exactly once with its line. Treat each delivery on its own: never mention another ball, the score, the match situation, shots, fielders, pace, line, length, the crowd or records.
Players appear only as the placeholders {striker} and {bowler}, with their braces, each at most once in a line. Every line has at least one of them, also for a wide or a no-ball. Never write a digit or a name.
When runs are scored, {striker} scores them "off {bowler}". Extras go to the team, never to {striker}.
Sound like a commentator who loves the game. Start the lines in different ways, and word a repeated outcome differently each time.
Only when freeHit is true you may also write "the free hit", as in "off the free hit". Then still say the outcome.
Use only these words, plus the extra words of that outcome:
${NEUTRAL.join(' ')}
Exclamations, now and then: ${EXCLAMATIONS.join(' ')}
${[...kinds].map(([outcome, same]) => describeOutcome(outcome, same.length, turn)).join('\n')}`;
};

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
  instructions: instructions(balls),
  // The only facts the model is given: what happened, never who, when or the score.
  input: JSON.stringify(
    balls.map((ball) => ({
      ref: String(ball.seq),
      outcome: labelOf(outcomeOf(ball)),
      freeHit: ball.freeHit,
    })),
  ),
  schema: SCHEMA,
  temperature: 0.8,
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
