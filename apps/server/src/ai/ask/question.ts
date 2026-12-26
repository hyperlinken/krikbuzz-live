/** Helpers that read a question literally, to check what a model says it contains. */

const WORDS = [
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen',
  'sixteen seventeen eighteen nineteen twenty',
]
  .join(' ')
  .split(' ');

const ORDINALS = [
  'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth',
  'thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth',
]
  .join(' ')
  .split(' ');

export const tidy = (question: string): string =>
  question
    .normalize('NFKC')
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[’‘`]/g, "'")
    .toLowerCase();

/** Every whole number the question mentions, as digits, words or ordinals. */
export function numbersIn(question: string): Set<number> {
  const found = new Set<number>();
  for (const [, digits] of tidy(question).matchAll(/(\d{1,4})(?:st|nd|rd|th)?/g)) {
    found.add(Number(digits));
  }
  for (const [word] of tidy(question).matchAll(/[a-z]+/g)) {
    const value = Math.max(WORDS.indexOf(word), ORDINALS.indexOf(word));
    if (value >= 0) found.add(value);
  }
  return found;
}

export function mentionsName(question: string, name: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${name.toLowerCase()}(?![\\p{L}\\p{N}])`, 'u').test(
    tidy(question),
  );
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
