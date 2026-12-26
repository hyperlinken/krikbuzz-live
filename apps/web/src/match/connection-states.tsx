import { timeOf } from '../lib/format.ts';
import { useLive, useLiveMatch } from '../live/context.tsx';
import { Problem, SkeletonRows } from '../ui/notice.tsx';

/** Appears when the score on screen may be old. A single quick retry is not worth a banner. */
export function StaleBanner() {
  const { feed, link, online, asOf, failures } = useLive();
  const match = useLiveMatch();
  const isPaused = link === 'paused';
  const isStale = feed && asOf !== null && link !== 'live' && (!online || failures > 1);
  return (
    <div role="status">
      {isPaused && (
        <p className="stale">
          <strong>Paused</strong> while you were away.{' '}
          <button type="button" onClick={() => match.resume()}>
            Continue
          </button>
        </p>
      )}
      {isStale && !isPaused && (
        <p className="stale">
          <strong>{online ? 'Reconnecting' : 'Offline'}</strong> · saved at {timeOf(asOf)}
        </p>
      )}
    </div>
  );
}

/** Before the first score has arrived, and with nothing saved from an earlier visit. */
export function FirstLoad() {
  const { online, failures } = useLive();
  const match = useLiveMatch();
  return (
    <>
      <section className="hero" aria-label="Score">
        <div className="hero-inner">
          <h1 className="visually-hidden">Krikbuzz Live</h1>
          <div className="hero-skeleton" aria-hidden="true">
            <div className="skeleton" />
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        </div>
      </section>
      <div className="first-load">
        {failures > 1 || !online ? (
          <Problem
            message={
              online
                ? 'We cannot reach the match right now. We will keep trying.'
                : 'You are offline, and there is no saved score on this device yet.'
            }
            onRetry={() => match.resume()}
          />
        ) : (
          <>
            <p className="visually-hidden" role="status">
              Loading the match
            </p>
            <SkeletonRows rows={6} />
          </>
        )}
      </div>
    </>
  );
}
