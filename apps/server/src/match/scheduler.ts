import { setTimeout as sleep } from 'node:timers/promises';
import type { BallEvent } from '@krikbuzz/contracts';
import type { Pool } from '../db/pool.ts';
import type { Logger } from '../log.ts';
import { advanceMatch } from './advance.ts';

/** A replica that lost the last race checks a little later, so one replica does the writing. */
const STANDBY_OFFSET_MS = 150;
const RETRY_MS = 250;

export interface SchedulerOptions {
  pool: Pool;
  matchId: string;
  intervalMs: number;
  onBall: (ball: BallEvent) => void;
  log: Logger;
}

/**
 * Bowls the demo forever, whether or not anyone is watching. It sleeps until the deadline stored
 * in the database, so a restart resumes the same game and downtime never causes a burst of balls.
 */
export class Scheduler {
  #options: SchedulerOptions;
  #abort = new AbortController();
  #loop: Promise<void> | null = null;
  #lastBallAt: number | null = null;
  #maxGapMs = 0;

  constructor(options: SchedulerOptions) {
    this.#options = options;
  }

  start(): void {
    this.#loop ??= this.#run();
  }

  /** Resolves once any ball in progress has been committed and announced. */
  async stop(): Promise<void> {
    this.#abort.abort();
    await this.#loop;
  }

  stats() {
    return {
      lastBallAgeMs: this.#lastBallAt === null ? null : Date.now() - this.#lastBallAt,
      maxGapMs: Math.round(this.#maxGapMs),
    };
  }

  #record(): void {
    const now = Date.now();
    if (this.#lastBallAt !== null) {
      this.#maxGapMs = Math.max(this.#maxGapMs, now - this.#lastBallAt);
    }
    this.#lastBallAt = now;
  }

  async #run(): Promise<void> {
    const { pool, matchId, intervalMs, onBall, log } = this.#options;
    const { signal } = this.#abort;
    while (!signal.aborted) {
      let waitMs = RETRY_MS;
      try {
        const result = await advanceMatch(pool, matchId, { intervalMs, trigger: 'timer' });
        if (result.status === 'committed') {
          this.#record();
          onBall(result.ball);
          waitMs = result.waitMs;
        } else {
          waitMs = result.waitMs + STANDBY_OFFSET_MS;
        }
      } catch (error) {
        log.error({ err: error, matchId }, 'ball not bowled, retrying');
      }
      await sleep(waitMs, undefined, { signal }).catch(() => {});
    }
  }
}
