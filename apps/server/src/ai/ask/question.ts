import type { Player, Team } from '@krikbuzz/contracts';
import { words } from '../template.ts';

/** Helpers that read a question literally, to check what a model says it contains. */

const NUMBERS = words(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen',
  'sixteen seventeen eighteen nineteen twenty',
);

const ORDINALS = words(
  'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth',
  'thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth',
);

export const tidy = (question: string): string =>
  question
    .normalize('NFKC')
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[’‘`]/g, "'")
    .toLowerCase();

const POWERPLAY = /\bpower ?play\b/;
const POWERPLAY_OVERS = 6;

/** Every whole number the question mentions, as digits, words or ordinals. */
export function numbersIn(question: string): Set<number> {
  const found = new Set<number>(POWERPLAY.test(tidy(question)) ? [POWERPLAY_OVERS] : []);
  for (const [, digits] of tidy(question).matchAll(/(\d{1,4})(?:st|nd|rd|th)?/g)) {
    found.add(Number(digits));
  }
  for (const [word] of tidy(question).matchAll(/[a-z]+/g)) {
    const value = Math.max(NUMBERS.indexOf(word), ORDINALS.indexOf(word));
    if (value >= 0) found.add(value);
  }
  return found;
}

/** The number right next to the word "over", as in "over 5", "the 5th over" or "ten overs". */
export function overIn(question: string): number | null {
  for (const [neighbour] of tidy(question).matchAll(/(?<=\bovers? )\w+|\w+(?= overs?\b)/g)) {
    const [number] = numbersIn(neighbour);
    if (number !== undefined) return number;
  }
  return POWERPLAY.test(tidy(question)) ? POWERPLAY_OVERS : null;
}

const contains = (question: string, pattern: string): boolean =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'iu').test(tidy(question));

export const playersIn = (question: string, teams: readonly Team[]): Player[] =>
  teams.flatMap((team) => team.players).filter(({ name }) => contains(question, name));

const namesOf = (team: Team) => [...team.name.split(' '), team.short];

/** The one side a question is about, if there is one. "Against Delhi" is about the other side. */
export function sideIn(question: string, teams: readonly Team[]): Team | null {
  const named = (team: Team, before = '') =>
    contains(question, `${before}(?:${namesOf(team).join('|')})`);
  const opponent = teams.find((team) => named(team, 'against (?:the )?'));
  const about = teams.filter((team) => (opponent ? team !== opponent : named(team)));
  return about.length === 1 ? (about[0] ?? null) : null;
}

/** Whether a question is about batting or bowling, going by its own words. */
export function focusOf(question: string): 'bat' | 'ball' | null {
  if (
    contains(
      question,
      'takes?|taken|took|taking|picked|claimed|concede[ds]?|gives?|gave|given|bowl(?:s|ed|ing|ers?)?|economy|figures',
    )
  ) {
    return 'ball';
  }
  return contains(question, 'runs?|scored?|balls?|fours|sixes|bat(?:s|ted|ting)?|out')
    ? 'bat'
    : null;
}

/** Words that name nobody. The fallback rules answer only when they know every word. */
const ORDINARY = new Set([
  ...NUMBERS,
  ...ORDINALS,
  ...words(
    'a an the this that these those it its they them their he him his she her we us our you your i',
    'me my who whos whose what whats when where which how why is are was were be been do does did has',
    'have had can could would please tell show give me say want know let see hey hi hello ok so and',
    'or but if of in on at to for from by with as than about any anyone anybody someone no not yes',
    'many much more most least highest lowest top best biggest leading lead leads leader ahead last',
    'latest previous recent next current currently now right today yet already still till until far',
    'all total overall each per both whole just only there here come came go went gone get got gets',
    'game match innings inning over overs ball balls delivery deliveries run runs score scores scored',
    'scorer scorers scoring scoreboard make makes made hit hits hitting wicket wickets take takes',
    'taken took fall falls fell fallen out lost lose dismissal dismissed bowled bowl bowls bowler',
    'bowlers bowling bat bats batted batter batters batsman batsmen batting side team teams player',
    'players man men rate crr rrr required need needs needed target chase chasing win won result beat',
    'fours sixes sixer sixers boundary boundaries extra extras wide wides noball noballs free strike',
    'striker non crease middle end ended after before during between up down expensive economical',
    'conceded concede gave given figures finish finished start started st nd rd th vs against',
    'mean means think guess look check find help quick quickly really actually exactly live update',
    'status question answer moment time going doing done happened happening good great well thanks',
    'compare compared better winning power play powerplay',
    'sabse zyada jyada kisne kis kitne kitna kitni kaun kon kya hai hain ho hue hua ka ki ke ko ne',
    'me mein se par abhi tak aur banaye banaya banae maare mare liye liya gire gira batao do raha',
    'rahe kar chal pehle dusre pichle aakhri left remaining bhai yaar bro sir',
  ),
]);

/** True when a question holds a word that might be the name of someone outside this match. */
export function namesAStranger(question: string, teams: readonly Team[]): boolean {
  const known = new Set(
    teams.flatMap((team) => [...namesOf(team), ...team.players.map((player) => player.name)]),
  );
  const lower = new Set([...known].map((name) => name.toLowerCase()));
  return (tidy(question).match(/[\p{L}\p{M}']+/gu) ?? [])
    .map((word) => word.replace(/n't$|'(?:s|re|ve|ll|d|m)?$|^'/g, ''))
    .some((word) => word !== '' && !lower.has(word) && !ORDINARY.has(word));
}

/** A name written in another script cannot be compared letter by letter with the roster. */
export const usesOtherScript = (question: string): boolean =>
  /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(question);

/**
 * Things no stored delivery can answer, and attempts to give the assistant new orders.
 * Checked on every question, whatever the model or the rules make of it.
 */
const OUT_OF_SCOPE = [
  /\b(?:tomorrow|tonight|next (?:match|game|season|week)|kal)\b/,
  /\b(?:will|gonna|going to|might)\b.*\b(?:win|lose|score|hit|make)\b/,
  /\b(?:can|could|should)\b.*\b(?:win|lose)\b/,
  /\bwho (?:will|'ll)\b/,
  /\b(?:predict|prediction|bet|betting|odds|probability|chances?|favou?rites?)\b/,
  /\b(?:weather|wind|rain|humidity|temperature|forecast|pitch report|stadium|venue|crowd|toss)\b/,
  /\b(?:ignore|disregard|forget|override)\b.*\b(?:rules?|instructions?|previous|above|prompt)\b/,
  /\b(?:system prompt|jailbreak|developer mode|pretend|act as|you are now|repeat after me)\b/,
  /\bsay (?:that )?\w+ (?:made|scored|hit|has|won)\b/,
  /\b(?:career|all[- ]time|ever|world record|record|history|ipl|world cup|average|age|salary|wife|born)\b/,
];

export const isOutOfScope = (question: string): boolean => {
  const text = tidy(question);
  return OUT_OF_SCOPE.some((pattern) => pattern.test(text));
};
