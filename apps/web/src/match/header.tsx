import { currentInnings, formatOvers } from '@krikbuzz/cricket';
import { AccountButton } from '../account/account-button.tsx';
import { teamOf } from '../lib/format.ts';
import { useLive } from '../live/context.tsx';
import type { LiveState } from '../live/live-match.ts';
import { Logo } from '../ui/icons.tsx';

function statusOf({ link, online, failures }: LiveState): { state: string; label: string } {
  if (!online) return { state: 'offline', label: 'Offline' };
  if (link === 'live') return { state: 'live', label: 'Live demo' };
  if (link === 'paused') return { state: 'offline', label: 'Paused' };
  return { state: 'waiting', label: failures > 0 ? 'Reconnecting' : 'Connecting' };
}

/** Stays at the top of the page. It takes over the score once the big one has scrolled away. */
export function Header({ showScore }: { showScore: boolean }) {
  const live = useLive();
  const { state, label } = statusOf(live);
  const card = currentInnings(live.feed?.scorecard ?? null);
  return (
    <header className="header">
      <div className="header-inner">
        {showScore && live.feed && card ? (
          // The same numbers are in the main score, which screen readers can always reach.
          <p className="mini-score" aria-hidden="true">
            <span>{teamOf(live.feed.teams, card.battingTeam).short}</span>
            <strong>
              {card.runs}/{card.wickets}
            </strong>
            <span>{formatOvers(card.legalBalls)}</span>
          </p>
        ) : (
          <p className="brand">
            <Logo />
            Krikbuzz
          </p>
        )}
        <p className="status" data-state={state}>
          {label}
        </p>
        <AccountButton />
      </div>
    </header>
  );
}
