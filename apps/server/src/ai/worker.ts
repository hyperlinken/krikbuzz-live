import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CommentaryEvent, InningsSummaryEvent, Scorecard } from '@krikbuzz/contracts';
import { applyBall } from '@krikbuzz/cricket';
import type { Config } from '../config.ts';
import type { Pool } from '../db/pool.ts';
import { closePool, createPool, withTransaction } from '../db/pool.ts';
import type { Logger } from '../log.ts';
import { readCycleBalls } from '../match/balls.ts';
import { appendEvents, reserveEventIds } from '../realtime/events.ts';
import { checkLines, commentaryPrompt } from './commentary.ts';
import type { Job } from './jobs.ts';
import { claimJobs, finishJobs, retryJobs, tidyTables } from './jobs.ts';
import type { Model } from './model.ts';
import { createModel, ModelError } from './model.ts';
import {
  checkHighlights,
  findHighlights,
  headline,
  plainHighlights,
  summaryPrompt,
} from './summary.ts';

const IDLE_MS = 400;
const TIDY_EVERY_MS = 60_000;
/** Nobody is waiting on these calls, so they get longer than chat or Ask. Below the job lease. */
const WORKER_TIMEOUT_MS = 20_000;
/** Pauses after a used-up quota when the provider does not say how long. They double each time. */
const FIRST_PAUSE_MS = 15_000;
const LONGEST_GUESS_MS = 300_000;
/** After this many tries a summary is published from the facts alone, and marked as such. */
const SUMMARY_ATTEMPTS = 3;

export interface WorkerOptions {
  pool: Pool;
  model: Model | null;
  commentaryModel: Model | null;
  log: Logger;
  /** Called after new events are committed, so the hub can send them without waiting. */
  onEvents: (matchId: string) => void;
  /** Whether anyone would see a line written now. Always true unless quota is being saved. */
  isWanted: () => boolean;
  /** Commentary requests allowed per minute, by all workers together. The batch grows to cover whatever that leaves. */
  requestsPerMinute: number;
  batchSize: number;
  timeoutMs: number;
}

const summaryBalls = async (pool: Pool, job: Job) => {
  const [cycleId = 0, innings = 0] = job.subject.split(':').map(Number);
  const balls = await readCycleBalls(pool, job.matchId, cycleId, job.seq);
  const card = balls.reduce<Scorecard | null>((next, ball) => applyBall(next, ball), null);
  return card?.innings.find((entry) => entry.innings === innings) ?? null;
};

/**
 * Writes commentary and innings summaries from stored jobs. It never runs inside a ball's
 * transaction, so a slow or broken provider cannot delay a score. Jobs survive a crash: another
 * worker picks them up when the lease runs out, and the first one to save wins.
 */
export class Worker {
  readonly id = randomUUID();
  #options: WorkerOptions;
  #abort = new AbortController();
  #loops: Promise<unknown> | null = null;
  /** The provider said the quota is used up, so nothing is sent before this time. */
  #pausedUntil = 0;
  #refusals = 0;

  constructor(options: WorkerOptions) {
    this.#options = options;
  }

  start(): void {
    this.#loops ??= Promise.all([
      this.#repeat(() => this.runCommentary(), this.#commentaryGapMs()),
      this.#repeat(() => this.runSummary(), IDLE_MS),
      this.#repeat(async () => {
        await tidyTables(this.#options.pool);
        return false;
      }, TIDY_EVERY_MS),
    ]);
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    await this.#loops;
  }

  #commentaryGapMs(): number {
    return 60_000 / this.#options.requestsPerMinute;
  }

  /** Runs `step` until stopped. It waits `gapMs` after work and polls gently when idle. */
  async #repeat(step: () => Promise<boolean>, gapMs: number): Promise<void> {
    const { signal } = this.#abort;
    while (!signal.aborted) {
      let worked = false;
      const started = Date.now();
      try {
        worked = await step();
      } catch (error) {
        this.#options.log.error({ err: error }, 'worker step failed');
      }
      const wait = worked
        ? Math.max(0, gapMs - (Date.now() - started))
        : Math.max(IDLE_MS, Math.min(gapMs, TIDY_EVERY_MS));
      await sleep(wait, undefined, { signal }).catch(() => {});
    }
  }

  /** One request covering the freshest balls that still need a line. Returns whether it ran. */
  async runCommentary(): Promise<boolean> {
    const { pool, commentaryModel: model, log, batchSize, timeoutMs, onEvents } = this.#options;
    // Without a provider the jobs wait an hour, in case one is configured, and then expire.
    if (!model || !this.#options.isWanted() || Date.now() < this.#pausedUntil) return false;
    const gapMs = this.#commentaryGapMs();
    const jobs = await claimJobs(pool, 'commentary', this.id, batchSize, gapMs);
    if (jobs.length === 0) return false;
    const byMatch = Map.groupBy(jobs, (job) => job.matchId);
    for (const [matchId, matchJobs] of byMatch) {
      const ids = matchJobs.map((job) => job.id);
      try {
        const balls = await this.#balls(matchId, matchJobs);
        const reply = await model.complete({ ...commentaryPrompt(balls), timeoutMs });
        this.#refusals = 0;
        const { accepted, rejected } = checkLines(balls, reply.json);
        await this.#saveLines(matchId, matchJobs, accepted, reply.model);
        const rejectedSeqs = new Set(rejected.map((line) => line.seq));
        await retryJobs(
          pool,
          matchJobs.filter((job) => rejectedSeqs.has(job.seq)).map((job) => job.id),
          this.id,
          'rejected line',
        );
        log.info(
          {
            task: 'commentary',
            model: reply.model,
            latencyMs: reply.latencyMs,
            tokens: reply.tokens,
            accepted: accepted.length,
            rejected: rejected.map((line) => line.problem),
          },
          'model call',
        );
        if (accepted.length > 0) onEvents(matchId);
      } catch (error) {
        await this.#giveBack(ids, error);
      }
    }
    return true;
  }

  /** Summarises one finished innings. Returns whether there was one waiting. */
  async runSummary(): Promise<boolean> {
    const { pool, model, log, timeoutMs, onEvents } = this.#options;
    const [job] = await claimJobs(pool, 'summary', this.id, 1);
    if (!job) return false;
    const card = await summaryBalls(pool, job);
    if (!card) {
      await retryJobs(pool, [job.id], this.id, 'innings not found');
      return true;
    }
    const candidates = findHighlights(card);
    let highlights: string[] | null = null;
    let writtenBy: string | null = null;
    if (model) {
      try {
        const reply = await model.complete({ ...summaryPrompt(candidates), timeoutMs });
        highlights = checkHighlights(candidates, reply.json);
        writtenBy = highlights && reply.model;
        log.info(
          {
            task: 'summary',
            model: reply.model,
            latencyMs: reply.latencyMs,
            ok: highlights !== null,
          },
          'model call',
        );
      } catch (error) {
        log.warn({ task: 'summary', err: error }, 'model call failed');
      }
      if (!highlights && job.attempts < SUMMARY_ATTEMPTS) {
        await retryJobs(pool, [job.id], this.id, 'no usable summary');
        return true;
      }
    }
    const event: InningsSummaryEvent = {
      type: 'innings_summary',
      matchId: job.matchId,
      cycleId: Number(job.subject.split(':')[0]),
      innings: card.innings,
      throughSeq: job.seq,
      headline: headline(card),
      highlights: highlights ?? plainHighlights(candidates),
      source: highlights ? 'ai' : 'feed',
    };
    await withTransaction(pool, async (client) => {
      if ((await finishJobs(client, [job.id], this.id)).size === 0) return;
      await client.query(
        `INSERT INTO summaries
           (match_id, cycle_id, innings, through_seq, headline, highlights, source, model)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [
          event.matchId,
          event.cycleId,
          event.innings,
          event.throughSeq,
          event.headline,
          JSON.stringify(event.highlights),
          event.source,
          writtenBy,
        ],
      );
      await appendEvents(client, job.matchId, await reserveEventIds(client, job.matchId), [event]);
    });
    onEvents(job.matchId);
    return true;
  }

  async #balls(matchId: string, jobs: Job[]) {
    const { rows } = await this.#options.pool.query<{
      seq: number;
      kind: 'legal' | 'wide' | 'no_ball' | 'bowled';
      batRuns: number;
      freeHit: boolean;
      striker: string;
      bowler: string;
    }>(
      `SELECT b.seq, b.kind, b.bat_runs AS "batRuns", b.free_hit AS "freeHit",
              c.names ->> b.striker_id AS striker, c.names ->> b.bowler_id AS bowler
       FROM balls b JOIN cycles c USING (match_id, cycle_id)
       WHERE b.match_id = $1 AND b.seq = ANY($2) ORDER BY b.seq`,
      [matchId, jobs.map((job) => job.seq)],
    );
    return rows;
  }

  /** Saves lines for the jobs this worker still owns, and announces them in the same commit. */
  async #saveLines(
    matchId: string,
    jobs: Job[],
    lines: Array<{ seq: number; text: string }>,
    model: string,
  ): Promise<void> {
    if (lines.length === 0) return;
    const jobBySeq = new Map(jobs.map((job) => [job.seq, job.id]));
    await withTransaction(this.#options.pool, async (client) => {
      const owned = await finishJobs(
        client,
        lines.map((line) => jobBySeq.get(line.seq) ?? 0),
        this.id,
      );
      const mine = lines.filter((line) => owned.has(jobBySeq.get(line.seq) ?? 0));
      if (mine.length === 0) return;
      await client.query(
        `INSERT INTO commentary (match_id, ball_seq, text, model)
         SELECT $1, line.seq, line.text, $3
         FROM jsonb_to_recordset($2::jsonb) AS line (seq bigint, text text)
         ON CONFLICT DO NOTHING`,
        [matchId, JSON.stringify(mine), model],
      );
      const events = mine.map(
        (line): CommentaryEvent => ({
          type: 'commentary',
          matchId,
          ballSeq: line.seq,
          text: line.text,
          source: 'ai',
        }),
      );
      const firstId = await reserveEventIds(client, matchId, events.length);
      await appendEvents(client, matchId, firstId, events);
    });
  }

  async #giveBack(ids: number[], error: unknown): Promise<void> {
    const { pool, log } = this.#options;
    const reason = error instanceof ModelError ? error.reason : 'worker error';
    log.warn({ task: 'commentary', reason, jobs: ids.length, err: error }, 'will retry');
    if (!(error instanceof ModelError && error.reason === 'rate_limited')) {
      await retryJobs(pool, ids, this.id, reason);
      return;
    }
    const guess = Math.min(FIRST_PAUSE_MS * 2 ** this.#refusals, LONGEST_GUESS_MS);
    const delayMs = error.retryAfterMs ?? guess;
    this.#refusals += 1;
    this.#pausedUntil = Date.now() + delayMs;
    // Running out of quota says nothing about the jobs, so it does not use up their attempts.
    await retryJobs(pool, ids, this.id, reason, { delayMs, countAttempt: false });
  }
}

/** A worker with its own small pool, so that AI work cannot take connections from fans. */
export function createWorker(
  config: Config,
  log: Logger,
  { onEvents, isWanted }: Pick<WorkerOptions, 'onEvents' | 'isWanted'>,
) {
  const pool = createPool({
    url: config.DATABASE_URL,
    pooled: config.DATABASE_POOLED,
    name: 'worker',
    max: 3,
    onError: (error) => log.warn({ err: error }, 'idle database connection lost'),
  });
  const worker = new Worker({
    pool,
    // Summaries lean on the commentary model first, which leaves the other one for Ask.
    model: createModel(
      config,
      [config.AI_MODEL_COMMENTARY, config.AI_MODEL].filter(Boolean).join(','),
    ),
    commentaryModel: createModel(config, config.AI_MODEL_COMMENTARY),
    log,
    onEvents,
    isWanted,
    requestsPerMinute: config.AI_COMMENTARY_RPM,
    batchSize: config.AI_COMMENTARY_BATCH,
    timeoutMs: WORKER_TIMEOUT_MS,
  });
  return {
    start: () => worker.start(),
    stop: async () => {
      await worker.stop();
      await closePool(pool);
    },
  };
}
