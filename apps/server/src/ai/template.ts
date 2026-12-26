/**
 * Model-written lines are templates, never finished sentences. The model may only place names and
 * numbers as {placeholders}, and every other word must come from a list that fits the facts.
 * The server fills in the recorded values, so an invented name or number has nowhere to hide.
 */

const PLACEHOLDER = /\{([a-zA-Z]+)\}/g;

export interface TemplateRules {
  /** Placeholders this line may use. */
  allowed: readonly string[];
  /** Placeholders it must use. */
  required?: readonly string[];
  vocabulary: ReadonlySet<string>;
  maxLength: number;
}

export const words = (...lists: string[]): string[] => lists.join(' ').split(/\s+/).filter(Boolean);

/** Returns why a line is unusable, or null when every part of it is accounted for. */
export function findProblem(line: string, rules: TemplateRules): string | null {
  if (line.length < 8 || line.length > rules.maxLength) return 'length';
  if (/[\r\n]/.test(line)) return 'more than one line';
  const used = [...line.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');
  if (used.some((name) => !rules.allowed.includes(name))) return 'unknown placeholder';
  if (rules.required?.some((name) => !used.includes(name))) return 'missing placeholder';
  const rest = line.replace(PLACEHOLDER, ' ');
  if (/[\p{N}{}]/u.test(rest)) return 'literal number';
  if (/[^\p{L}\s.,!'’:;–—-]/u.test(rest)) return 'unexpected character';
  const stray = (
    rest
      .toLowerCase()
      .replaceAll('’', "'")
      .match(/[\p{L}'-]+/gu) ?? []
  )
    .map((word) => word.replace(/'s$/, '').replace(/^['-]+|['-]+$/g, ''))
    .find((word) => word !== '' && !rules.vocabulary.has(word));
  return stray === undefined ? null : `word "${stray}"`;
}

export const fill = (line: string, values: Record<string, string | number>): string => {
  const text = line.replace(PLACEHOLDER, (_, name: string) => String(values[name] ?? '')).trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
