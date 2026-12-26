import type { Player, Team } from '@krikbuzz/contracts';
import { OVERS_PER_INNINGS } from '@krikbuzz/contracts';

const squad = (prefix: string, names: string[]): Player[] =>
  names.map((name, index) => ({
    id: `${prefix}-${String(index + 1).padStart(2, '0')}`,
    name,
  }));

/** Both sides are fictional. The first three Delhi batters match the reference fixtures. */
export const DELHI: Team = {
  id: 'DEL',
  name: 'Delhi Meteors',
  short: 'DEL',
  players: squad('del', [
    'Arjun',
    'Dev',
    'Kabir',
    'Rohan',
    'Ishaan',
    'Vihaan',
    'Yash',
    'Farhan',
    'Tejas',
    'Manav',
    'Zaid',
  ]),
};

export const MUMBAI: Team = {
  id: 'MUM',
  name: 'Mumbai Tides',
  short: 'MUM',
  players: squad('mum', [
    'Aarav',
    'Neel',
    'Samar',
    'Pranav',
    'Kiran',
    'Omkar',
    'Noor',
    'Rafiq',
    'Jatin',
    'Sahir',
    'Lakshya',
  ]),
};

export const TEAMS: readonly [Team, Team] = [DELHI, MUMBAI];

export function teamById(id: string): Team {
  const team = TEAMS.find((candidate) => candidate.id === id);
  if (!team) throw new Error(`Unknown team ${id}`);
  return team;
}

export function opponentOf(id: string): Team {
  return teamById(id).id === DELHI.id ? MUMBAI : DELHI;
}

/** The side batting first alternates between games. Odd cycles start with Delhi. */
export function battingFirst(cycleId: number): Team {
  return cycleId % 2 === 1 ? DELHI : MUMBAI;
}

/**
 * Which of the five bowlers (players 7 to 11) bowls each over. Every bowler gets
 * exactly four overs and nobody bowls two in a row, so the quota can never be broken.
 */
export const BOWLING_PLAN: readonly number[] = [
  0, 1, 0, 1, 2, 3, 2, 3, 4, 2, 4, 3, 4, 2, 0, 4, 1, 3, 0, 1,
];

const FIRST_BOWLER = 6;

export function bowlerFor(team: Team, over: number): Player {
  const slot = BOWLING_PLAN[over - 1];
  const bowler = slot === undefined ? undefined : team.players[FIRST_BOWLER + slot];
  if (!bowler) throw new Error(`No bowler for over ${over} of ${OVERS_PER_INNINGS}`);
  return bowler;
}
