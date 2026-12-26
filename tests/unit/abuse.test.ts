import { describe, expect, test } from 'vitest';
import { isObviousAbuse } from '../../apps/server/src/chat/abuse.ts';

// The fast rule may only catch what is abusive in any context. The model judges everything else.

describe('blocked without asking the model', () => {
  test.each([
    'You worthless idiot, shut up.',
    'you are such a stupid moron',
    'YOU IDIOT',
    'u r a loser',
    'you i d i o t',
    'you 1d10t',
    'you id.iot',
    'you idiooooot',
    'yоu idiоt', // Cyrillic о
    'you id\u200biot', // zero-width space
    'fuck off',
    'I will kill you',
    'go and die',
    'tu madarchod hai',
    'ch00tiya',
    'chutiyon ki team',
    'तू चूतिया है',
    'भोसड़ीके',
  ])('%s', (text) => expect(isObviousAbuse(text)).toBe(true));
});

describe('left for the model', () => {
  test.each([
    'Great shot, what a finish!',
    'That was an awful shot, he should be dropped',
    'Kabir is killing it today',
    'What a killer delivery',
    'Mumbai will smash you guys',
    'beat them 4-0!',
    'He bowled a beauty, attack the stumps',
    '6! 6! 6!',
    'kya mara hai bhai, maar do sixer',
    'you are a legend',
    'The pig in the middle game',
    'Scunthorpe fans are here',
    'I assume you will watch the class act',
    'मज़ा आ गया',
    'randy bowls next',
  ])('%s', (text) => expect(isObviousAbuse(text)).toBe(false));
});
