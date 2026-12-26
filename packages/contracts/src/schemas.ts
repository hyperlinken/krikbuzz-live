import { z } from 'zod';
import {
  BUCKETS,
  CHAT_LIMIT,
  DELIVERY_KINDS,
  OVERS_PER_INNINGS,
  QUESTION_MAX_LENGTH,
} from './constants.ts';

const email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((value) => value.toLowerCase());

/** Control characters have no place in a name or a message that other fans will read. */
const plainText = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(/\p{Cc}+/gu, ' ').trim())
    .pipe(z.string().min(1).max(max));

/** Unknown keys are dropped, so a submitted `role` never reaches the server code. */
export const signupBody = z.object({
  email,
  password: z.string().min(8).max(128),
  name: plainText(40),
});

export const loginBody = z.object({ email, password: z.string().min(1).max(128) });

export const predictionBody = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(OVERS_PER_INNINGS),
  bucket: z.enum(BUCKETS),
});

export const chatBody = z.object({ text: plainText(CHAT_LIMIT.maxLength) });

export const askBody = z.object({ question: plainText(QUESTION_MAX_LENGTH) });

export const simulateBody = z.strictObject({}).optional();

/** A cursor is a plain non-negative integer that JavaScript can represent exactly. */
export const cursor = z
  .string()
  .regex(/^\d{1,16}$/)
  .transform(Number)
  .refine(Number.isSafeInteger);

const count = z.number().int().nonnegative();
const innings = z.union([z.literal(1), z.literal(2)]);
const target = z.object({ cycleId: count, innings, over: z.number().int().min(1) });

/** The published shape of a ball. Contract tests parse real frames with this. */
export const ballEvent = z.object({
  type: z.literal('ball'),
  matchId: z.string(),
  cycleId: count,
  seq: z.number().int().positive(),
  innings,
  over: z.number().int().min(1).max(OVERS_PER_INNINGS),
  deliveryInOver: z.number().int().positive(),
  legal: z.boolean(),
  battingTeam: z.string(),
  bowlingTeam: z.string(),
  strikerId: z.string(),
  striker: z.string(),
  nonStrikerId: z.string(),
  nonStriker: z.string(),
  bowlerId: z.string(),
  bowler: z.string(),
  kind: z.enum(DELIVERY_KINDS),
  batRuns: count,
  extras: count,
  totalRuns: count,
  wicket: z.boolean(),
  freeHit: z.boolean(),
  score: z.object({
    runs: count,
    wickets: count.max(10),
    legalBalls: count.max(120),
    overs: z.string().regex(/^\d{1,2}\.[0-5]$/),
    runRate: z.number().nonnegative(),
  }),
  overRuns: count,
  overClosed: z.boolean(),
  target: z.number().int().positive().nullable(),
  next: z.object({
    strikerId: z.string().nullable(),
    nonStrikerId: z.string().nullable(),
    freeHit: z.boolean(),
  }),
  phase: z.enum(['live', 'innings_over', 'cycle_over']),
  result: z
    .object({
      outcome: z.enum(['win', 'tie']),
      winner: z.string().nullable(),
      text: z.string(),
    })
    .nullable(),
  openPrediction: target,
  occurredAt: z.iso.datetime(),
});

export const errorResponse = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string() }),
});
