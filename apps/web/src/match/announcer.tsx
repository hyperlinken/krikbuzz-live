import type { BallEvent } from '@krikbuzz/contracts';
import { describeBall } from '@krikbuzz/cricket';
import { useEffect, useRef, useState } from 'react';
import { plural, teamOf } from '../lib/format.ts';
import { useLive } from '../live/context.tsx';
import type { Recap } from '../live/feed.ts';

/** Only the moments a listener would want to be interrupted for. */
function moment(ball: BallEvent, team: string): string | null {
  const score = `${team} ${ball.score.runs} for ${ball.score.wickets}.`;
  if (ball.result) return `${describeBall(ball)} ${ball.result.text}.`;
  if (ball.wicket) return `Wicket! ${describeBall(ball)} ${score}`;
  if (ball.batRuns >= 4) return `${describeBall(ball)} ${score}`;
  return ball.overClosed ? `End of over ${ball.over}. ${score}` : null;
}

export function recapText({ balls, runs, wickets }: Recap): string {
  const missed = `You missed ${plural(balls, 'ball')}`;
  if (runs === null || wickets === null) return `${missed}.`;
  return `${missed}: ${plural(runs, 'run')}, ${wickets === 0 ? 'no wickets' : plural(wickets, 'wicket')}.`;
}

/** Reads big moments aloud for screen readers. A catch-up is one sentence, not every ball. */
export function Announcer() {
  const { feed, link, recap } = useLive();
  const [text, setText] = useState('');
  const heard = useRef<number | null>(null);

  useEffect(() => {
    const ball = feed?.balls.at(-1);
    if (!ball || link !== 'live') return;
    const isNext = heard.current === ball.seq - 1;
    heard.current = ball.seq;
    const spoken = isNext ? moment(ball, teamOf(feed?.teams ?? [], ball.battingTeam).name) : null;
    if (spoken) setText(spoken);
  }, [feed, link]);

  useEffect(() => {
    if (recap) setText(`Back live. ${recapText(recap)}`);
  }, [recap]);

  return (
    <p className="visually-hidden" role="status">
      {text}
    </p>
  );
}
