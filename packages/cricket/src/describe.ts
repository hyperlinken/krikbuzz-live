import type { BallEvent } from '@krikbuzz/contracts';
import { BALLS_PER_OVER } from '@krikbuzz/contracts';

type Described = Pick<BallEvent, 'kind' | 'batRuns' | 'striker' | 'bowler' | 'freeHit'>;

/** The short mark on an over chip. Always text, so it never depends on colour. */
export function ballChip(ball: Pick<BallEvent, 'kind' | 'batRuns'>): string {
  if (ball.kind === 'bowled') return 'W';
  if (ball.kind === 'wide') return 'Wd';
  if (ball.kind === 'no_ball') return ball.batRuns > 0 ? `Nb+${ball.batRuns}` : 'Nb';
  return String(ball.batRuns);
}

/** The same mark, spelled out for assistive technology. */
export function ballLabel(ball: Pick<BallEvent, 'kind' | 'batRuns'>): string {
  if (ball.kind === 'bowled') return 'Wicket, bowled';
  if (ball.kind === 'wide') return 'Wide, 1 run';
  if (ball.kind === 'no_ball') {
    return ball.batRuns > 0 ? `No-ball plus ${ball.batRuns} off the bat` : 'No-ball, 1 run';
  }
  if (ball.batRuns === 0) return 'Dot ball';
  if (ball.batRuns === 4) return 'Four';
  if (ball.batRuns === 6) return 'Six';
  return ball.batRuns === 1 ? '1 run' : `${ball.batRuns} runs`;
}

/** A plain sentence built only from the recorded ball. Shown until the AI line arrives. */
export function describeBall(ball: Described): string {
  const { striker, bowler } = ball;
  if (ball.kind === 'bowled') return `${striker} is bowled by ${bowler}.`;
  if (ball.kind === 'wide') return `Wide from ${bowler}. One extra.`;
  if (ball.kind === 'no_ball') {
    if (ball.batRuns === 0) return `No-ball from ${bowler}. One extra and a free hit.`;
    const runs = ball.batRuns === 1 ? 'a single' : 'four';
    return `No-ball from ${bowler}, and ${striker} gets ${runs} off the bat.`;
  }
  const suffix = ball.freeHit ? ' off the free hit.' : '.';
  switch (ball.batRuns) {
    case 0:
      return ball.freeHit ? `No run for ${striker} off the free hit.` : `No run for ${striker}.`;
    case 1:
      return `${striker} takes a single${suffix}`;
    case 2:
      return `Two for ${striker}${suffix}`;
    case 3:
      return `Three for ${striker}${suffix}`;
    case 4:
      return `Four for ${striker}${suffix}`;
    default:
      return `Six for ${striker}${suffix}`;
  }
}

/**
 * The ball's number as commentators say it: the last ball of over 9 is "8.6", and a wide shares
 * its number with the ball bowled again after it.
 */
export function ballNumber(ball: Pick<BallEvent, 'over' | 'legal' | 'score'>): string {
  const legalInOver = ball.score.legalBalls - (ball.over - 1) * BALLS_PER_OVER;
  return `${ball.over - 1}.${ball.legal ? legalInOver : legalInOver + 1}`;
}
