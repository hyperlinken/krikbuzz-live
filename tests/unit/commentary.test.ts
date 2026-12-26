import { describe, expect, test } from 'vitest';
import {
  COMMENTARY_INSTRUCTIONS,
  checkLines,
  commentaryInput,
  renderLine,
} from '../../apps/server/src/ai/commentary.ts';

const base = { seq: 1, striker: 'Dev', bowler: 'Noor', freeHit: false, batRuns: 0 };
const balls = {
  dot: { ...base, kind: 'legal' },
  single: { ...base, kind: 'legal', batRuns: 1 },
  four: { ...base, kind: 'legal', batRuns: 4 },
  six: { ...base, kind: 'legal', batRuns: 6 },
  bowled: { ...base, kind: 'bowled' },
  wide: { ...base, kind: 'wide' },
  noBallFour: { ...base, kind: 'no_ball', batRuns: 4 },
  freeHitSix: { ...base, kind: 'legal', batRuns: 6, freeHit: true },
} as const;

describe('lines that fit the ball are published with the recorded names', () => {
  test.each([
    ['dot', '{bowler} gives {striker} nothing.', 'Noor gives Dev nothing.'],
    ['dot', 'No run, {striker} stays quiet.', 'No run, Dev stays quiet.'],
    ['dot', 'Nothing off that one from {bowler}.', 'Nothing off that one from Noor.'],
    ['single', '{striker} takes a single off {bowler}.', 'Dev takes a single off Noor.'],
    ['four', 'Four! {striker} finds the rope off {bowler}.', 'Four! Dev finds the rope off Noor.'],
    [
      'six',
      '{striker} launches {bowler}’s delivery all the way for six!',
      'Dev launches Noor’s delivery all the way for six!',
    ],
    [
      'bowled',
      'Bowled! {bowler} hits the stumps and {striker} has to go.',
      'Bowled! Noor hits the stumps and Dev has to go.',
    ],
    [
      'wide',
      '{bowler} strays wide and gives away an extra.',
      'Noor strays wide and gives away an extra.',
    ],
    [
      'noBallFour',
      'No-ball from {bowler}, and {striker} finds the rope for four.',
      'No-ball from Noor, and Dev finds the rope for four.',
    ],
    [
      'freeHitSix',
      '{striker} sails the free hit over the rope for six.',
      'Dev sails the free hit over the rope for six.',
    ],
  ] as const)('%s: %s', (ball, line, text) => {
    expect(renderLine(balls[ball], line)).toEqual({ ok: true, text });
  });
});

describe('lines that say anything else are refused', () => {
  test.each([
    ['a number', 'four', '{striker} hits 4 off {bowler}.'],
    ['a name the model wrote itself', 'four', 'Kabir finds the rope for four off {bowler}.'],
    ['a wicket on a six', 'six', '{striker} is bowled, but it is a six.'],
    ['a six on a four', 'four', '{striker} clears the rope for six.'],
    ['a four on a dot', 'dot', 'Four! {striker} finds the rope.'],
    ['a free hit that was not one', 'six', '{striker} sails the free hit for six.'],
    ['a shot nobody recorded', 'four', '{striker} drives through cover for four.'],
    ['the match situation', 'four', '{striker} finds the rope for four in a tense chase.'],
    ['the bowler scoring', 'four', '{bowler} finds the rope for four.'],
    [
      'the striker taking the wicket',
      'bowled',
      '{striker} hits the stumps and {bowler} has to go.',
    ],
    ['no outcome', 'single', '{striker} finds a moment here.'],
    ['nobody named', 'dot', 'Nothing off that delivery.'],
    ['one run on a dot', 'dot', 'A dot, but {striker} takes one.'],
    ['one run on a six', 'six', '{striker} goes for six and takes one.'],
    ['a run on a dot', 'dot', '{striker} takes a run and it is not a dot.'],
    ['an unknown placeholder', 'dot', '{fielder} stays quiet, no run.'],
    ['two lines', 'dot', 'No run for {striker}.\nWhat a ball.'],
    ['markup', 'dot', '<b>No run</b> for {striker}.'],
    ['nothing', 'dot', ''],
  ] as const)('%s', (_, ball, line) => {
    expect(renderLine(balls[ball], line).ok).toBe(false);
  });
});

test('one bad line in a batch costs only that line', () => {
  const batch = [
    { ...balls.four, seq: 11 },
    { ...balls.dot, seq: 12 },
    { ...balls.six, seq: 13 },
    { ...balls.wide, seq: 14 },
  ];
  const reply = {
    lines: [
      { ref: '13', line: 'Six! {striker} clears the rope.' },
      { ref: '11', line: '{striker} finds the rope for four.' },
      { ref: '12', line: '{striker} makes 99.' },
      { ref: '99', line: 'No run for {striker}.' },
    ],
  };
  expect(checkLines(batch, reply)).toEqual({
    accepted: [
      { seq: 11, text: 'Dev finds the rope for four.' },
      { seq: 13, text: 'Six! Dev clears the rope.' },
    ],
    rejected: [
      { seq: 12, problem: 'literal number' },
      { seq: 14, problem: 'missing' },
    ],
  });
  expect(checkLines(batch, 'not json').accepted).toEqual([]);
});

test('a ball answered twice is refused, because one of the answers is wrong', () => {
  const twice = { ref: '1', line: '{striker} takes a single.' };
  expect(checkLines([balls.single], { lines: [twice, twice] }).accepted).toEqual([]);
});

test('the model is told the outcome and nothing about who, when or the score', () => {
  expect(JSON.parse(commentaryInput([{ ...balls.six, seq: 7 }]))).toEqual([
    { ref: '7', outcome: 'six', freeHit: false },
  ]);
  expect(COMMENTARY_INSTRUCTIONS).not.toMatch(/\bDev\b|\bNoor\b/);
});
