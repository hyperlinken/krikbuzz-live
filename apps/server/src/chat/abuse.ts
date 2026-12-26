/**
 * A short list of things that are abusive in any context. It exists so that obvious abuse is
 * refused even when the model is down. Everything else, including banter, sarcasm and criticism
 * of a player's shot, is the model's call. Keep this list small: a false block here is final.
 */
const ALWAYS_ABUSIVE = [
  // English
  'motherfucker(?:s)?',
  'cunt(?:s)?',
  'fag(?:got)?(?:s)?',
  'nigg(?:er|a)(?:s)?',
  'whore(?:s)?',
  'slut(?:s)?',
  // Hindi in Latin script
  'm(?:a|aa)d(?:a|e)r ?ch(?:o|oo)d',
  'b(?:e|a)h(?:a|e)?n ?ch(?:o|oo)d',
  'bhosd?i ?ke?',
  'bhosadi(?:ke)?',
  'ch(?:u|oo)ti?y(?:a|e|on)',
  'g(?:a|aa)ndu',
  'randi',
  'haram(?:i|khor|zada|zade)',
  // Hindi
  'मादरचोद',
  'बहनचोद',
  'भोसड़ीके',
  'चूतिया',
  'चूतिये',
  'गांडू',
  'रंडी',
  'हरामी',
  'हरामखोर',
];

const INSULT =
  '(?:idiot|moron|imbecile|loser|scum(?:bag)?|retard|pig|bastard|bitch|asshole|dumbass)s?';

const DIRECTED = [
  `(?:you|u|ur|you're|youre|your)(?: (?:are|r|all|such|a|an|bloody|fucking|stupid|worthless|useless|pathetic|dumb|ugly|absolute|complete|total)){0,4} ${INSULT}`,
  `shut up(?: you)? ${INSULT}`,
  '(?:fuck|screw) (?:you|u|off)',
  "(?:i|we)(?: will|ll|'ll| am going to| gonna)(?: \\p{L}+)? (?:kill|murder|rape|stab) (?:you|u|your)",
  'kill (?:yourself|urself|ur self)',
  'kys',
  '(?:go|please) (?:and )?die',
  'hope (?:you|u) die',
  'jaan se maa?r',
];

// \b does not understand Devanagari, so the edges are spelled out.
const ABUSE = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}])(?:${[...ALWAYS_ABUSIVE, ...DIRECTED].join('|')})(?![\\p{L}\\p{M}\\p{N}])`,
  'u',
);

const LOOKALIKES: Record<string, string> = {
  а: 'a',
  е: 'e',
  о: 'o',
  р: 'p',
  с: 'c',
  х: 'x',
  у: 'y',
  і: 'i',
  ѕ: 's',
  ј: 'j',
  ԁ: 'd',
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
  '!': 'i',
};

/** Undoes the usual ways of hiding a word: invisible characters, accents, digits, punctuation. */
export function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .split(/\s+/)
    .map((word) =>
      // "6" or "4!" on its own is a score, so digits are only read as letters inside a word.
      /\p{L}/u.test(word)
        ? word.replace(/[аеорсхуіѕјԁ013457@$]|!(?=\p{L})/gu, (mark) => LOOKALIKES[mark] ?? mark)
        : word,
    )
    .join(' ')
    .replace(/(?<=\p{L})[.*_-]+(?=\p{L})/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}']+/gu, ' ')
    .trim();
}

/** Joins letters typed one at a time, as in "i d i o t". */
const joinSpaced = (text: string) =>
  text.replace(/(?<![\p{L}\p{M}])(?:\p{L} ){2,}\p{L}(?![\p{L}\p{M}])/gu, (letters) =>
    letters.replaceAll(' ', ''),
  );

/** "idiooot" and "asssshole" need different squeezing, so both spellings are tried. */
const squeeze = (text: string) => [
  text,
  text.replace(/(\p{L})\1{2,}/gu, '$1'),
  text.replace(/(\p{L})\1{2,}/gu, '$1$1'),
];

export function isObviousAbuse(text: string): boolean {
  const clean = normalise(text);
  return [clean, joinSpaced(clean)].flatMap(squeeze).some((candidate) => ABUSE.test(candidate));
}
