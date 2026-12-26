import type { Bucket, Score } from '@krikbuzz/contracts';
import { BALLS_PER_OVER, BUCKETS } from '@krikbuzz/contracts';

/** Completed legal deliveries as `whole.remainder`: 51 legal balls is "8.3". */
export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

/** Runs per six legal balls at full precision. Zero before the first legal ball. */
export function runRate(runs: number, legalBalls: number): number {
  return legalBalls === 0 ? 0 : (runs * BALLS_PER_OVER) / legalBalls;
}

export function formatRate(rate: number, legalBalls: number): string {
  return legalBalls === 0 ? '–' : rate.toFixed(2);
}

export function scoreOf(runs: number, wickets: number, legalBalls: number): Score {
  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: Math.round(runRate(runs, legalBalls) * 100) / 100,
  };
}

export function bucketFor(overRuns: number): Bucket {
  if (overRuns <= 5) return '0-5';
  return overRuns <= 10 ? '6-10' : '11+';
}

/** 10 for the right bucket, 3 for the one next to it, nothing for two away. */
export function pointsFor(picked: Bucket, actual: Bucket): 0 | 3 | 10 {
  const distance = Math.abs(BUCKETS.indexOf(picked) - BUCKETS.indexOf(actual));
  if (distance === 0) return 10;
  return distance === 1 ? 3 : 0;
}
