import { describe, expect, test } from 'vitest';
import {
  checkLines,
  commentaryPrompt,
  renderLine,
  STYLE_EXAMPLES,
} from '../../apps/server/src/ai/commentary.ts';

const base = { seq: 1, striker: 'Dev', bowler: 'Noor', freeHit: false, batRuns: 0 };
const balls = {
  dot: { ...base, kind: 'legal' },
  single: { ...base, kind: 'legal', batRuns: 1 },
  four: { ...base, kind: 'legal', batRuns: 4 },
  six: { ...base, kind: 'legal', batRuns: 6 },
  bowled: { ...base, kind: 'bowled' },
  wide: { ...base, kind: 'wide' },
  noBall: { ...base, kind: 'no_ball' },
  noBallSingle: { ...base, kind: 'no_ball', batRuns: 1 },
  noBallFour: { ...base, kind: 'no_ball', batRuns: 4 },
  two: { ...base, kind: 'legal', batRuns: 2 },
  three: { ...base, kind: 'legal', batRuns: 3 },
  freeHitWide: { ...base, kind: 'wide', freeHit: true },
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
    [
      'four',
      'Wow, what a four from {striker} off {bowler}!',
      'Wow, what a four from Dev off Noor!',
    ],
    // A real model wrote this one, and an earlier rule refused it.
    [
      'noBallFour',
      '{bowler} concedes a no-ball, {striker} smashes a four',
      'Noor concedes a no-ball, Dev smashes a four.',
    ],
    // So are left-out braces and articles.
    ['single', 'striker gets a single off bowler', 'Dev gets a single off Noor.'],
    ['wide', 'The bowler strays wide.', 'Noor strays wide.'],
    ['single', '{striker} takes single off {bowler}.', 'Dev takes a single off Noor.'],
    ['freeHitSix', 'Six for {striker} on free hit!', 'Six for Dev on the free hit!'],
    [
      'noBallSingle',
      '{bowler} oversteps, no-ball and a single for {striker}.',
      'Noor oversteps, no-ball and a single for Dev.',
    ],
    [
      'noBallFour',
      '{bowler} oversteps, and {striker} hits the no-ball for four',
      'Noor oversteps, and Dev hits the no-ball for four.',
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
    ['a wicket on a dot', 'dot', 'No run as {bowler} bowls {striker}.'],
    // The next four were written by a real model.
    ['two extras on a wide', 'wide', 'That is a wide from {bowler}, extra runs!'],
    ['a bowler off himself', 'freeHitWide', '{bowler} strays wide off {bowler} free hit.'],
    ['a wide for the batter', 'wide', '{bowler} strays wide, extra to {striker}.'],
    ['words in the wrong order', 'freeHitSix', '{striker} smashes six off {bowler} free hit.'],
    ['a free hit before it is bowled', 'noBallFour', 'No-ball, four off the free hit, {striker}.'],
    [
      'the bowler scoring off a no-ball',
      'noBallFour',
      '{bowler} oversteps and hits a no-ball four.',
    ],
    ['the bowler scoring after a no-ball', 'noBallFour', 'No-ball, and {bowler} smashes a four.'],
    ['an unknown placeholder', 'dot', '{fielder} stays quiet, no run.'],
    ['two lines', 'dot', 'No run for {striker}.\nWhat a ball.'],
    ['markup', 'dot', '<b>No run</b> for {striker}.'],
    ['nothing', 'dot', ''],
  ] as const)('%s', (_, ball, line) => {
    expect(renderLine(balls[ball], line).ok).toBe(false);
  });
});

test('the style examples keep the rules they teach', () => {
  const { noBall, noBallSingle, noBallFour, ...rest } = balls;
  const ballFor = {
    ...rest,
    no_ball: noBall,
    no_ball_single: noBallSingle,
    no_ball_four: noBallFour,
  };
  const refused = STYLE_EXAMPLES.map(({ outcome, line }) => ({
    line,
    result: renderLine(ballFor[outcome], line),
  })).filter(({ result }) => !result.ok);
  expect(refused).toEqual([]);
});

test('the examples change from batch to batch, with more of them for a repeated outcome', () => {
  const shownFor = (seq: number, count: number) => {
    const batch = Array.from({ length: count }, (_, index) => ({
      ...balls.four,
      seq: seq + index,
    }));
    const { instructions } = commentaryPrompt(batch);
    return STYLE_EXAMPLES.filter(({ line }) => instructions.includes(line)).map(({ line }) => line);
  };
  expect(shownFor(1, 1)).toHaveLength(1);
  expect(shownFor(1, 1)).not.toEqual(shownFor(2, 1));
  expect(shownFor(1, 8)).toHaveLength(3);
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
  const { instructions, input } = commentaryPrompt([{ ...balls.six, seq: 7 }]);
  expect(JSON.parse(input)).toEqual([{ ref: '7', outcome: 'six', freeHit: false }]);
  expect(instructions).not.toMatch(/\bDev\b|\bNoor\b/);
  // The model copies the outcome's spelling, so it is given the one a line may use.
  expect(commentaryPrompt([balls.noBallFour]).input).toContain('"no-ball and a four"');
});
