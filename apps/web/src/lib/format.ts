import type { Team, TeamId } from '@krikbuzz/contracts';

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** "8:22 pm", with the date in front when it was not today. */
export function timeOf(at: number | string): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return today ? clock.format(date) : `${day.format(date)}, ${clock.format(date)}`;
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

export const ordinal = (innings: 1 | 2): string => (innings === 1 ? '1st' : '2nd');

/** Bucket strings use a hyphen on the wire and an en dash on screen. */
export const bucketText = (bucket: string): string => bucket.replace('-', '–');

export const teamOf = (teams: Team[], id: TeamId): Team =>
  teams.find((team) => team.id === id) ?? { id, name: id, short: id, players: [] };
