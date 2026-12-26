import type { Bucket, Prediction, PredictionTarget } from '@krikbuzz/contracts';
import { BUCKETS } from '@krikbuzz/contracts';
import { currentInnings } from '@krikbuzz/cricket';
import { useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { useState } from 'react';
import { useSession } from '../account/session.tsx';
import { matchPath, messageOf, postJson } from '../lib/api.ts';
import { bucketText, plural } from '../lib/format.ts';
import { useLive, useLiveMatch } from '../live/context.tsx';
import type { Feed } from '../live/feed.ts';
import { PICKS, usePicks } from '../live/queries.ts';
import { CheckIcon } from '../ui/icons.tsx';

const keyOf = ({ cycleId, innings, over }: PredictionTarget) => `${cycleId}/${innings}/${over}`;

/** "Over 9", with the innings or game in front when it is not the one being played. */
export function overName(target: PredictionTarget, feed: Feed): string {
  if (target.cycleId > feed.cycleId) return `Next game, over ${target.over}`;
  const playing = currentInnings(feed.scorecard)?.innings ?? target.innings;
  return target.innings === playing ? `Over ${target.over}` : `Next innings, over ${target.over}`;
}

/** A result is news for about three overs. After that it is on the Ranks tab. */
const NEWS_BALLS = 20;

/** What happened to the picks for overs that have already started. */
function EarlierPicks({ picks, feed }: { picks: Prediction[]; feed: Feed }) {
  const playing = picks.find(
    (pick) => pick.status === 'pending' && keyOf(pick) !== keyOf(feed.openPrediction),
  );
  const recentOvers = new Set(feed.balls.slice(-NEWS_BALLS).map(keyOf));
  const scored = picks.find((pick) => pick.status === 'scored' && recentOvers.has(keyOf(pick)));
  const over = currentInnings(feed.scorecard)?.overs.at(-1);
  return (
    <>
      {playing && over && (
        <p className="pick-line">
          Over {playing.over} is on: <strong>{plural(over.runs, 'run')}</strong> so far. You picked{' '}
          <strong>{bucketText(playing.bucket)}</strong>.
        </p>
      )}
      {scored && (
        <p className="pick-line" data-points={scored.points}>
          Over {scored.over} went for {scored.actualRuns}. Your {bucketText(scored.bucket)} earned{' '}
          <strong>{plural(scored.points ?? 0, 'point')}</strong>.
        </p>
      )}
    </>
  );
}

export function PredictionCard({ feed }: { feed: Feed }) {
  const { user, signIn } = useSession();
  const { link } = useLive();
  const match = useLiveMatch();
  const queries = useQueryClient();
  const picks = usePicks(user !== null).data?.predictions ?? [];
  const target = feed.openPrediction;
  const [choice, setChoice] = useState<{ over: string; bucket: Bucket } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A choice belongs to one over. Once that over starts, the choice is gone, never moved along.
  const chosen = choice?.over === keyOf(target) ? choice.bucket : null;
  const locked = picks.find((pick) => keyOf(pick) === keyOf(target));
  const name = overName(target, feed);
  const isLive = link === 'live';

  const lockIn = async (event: FormEvent) => {
    event.preventDefault();
    if (!chosen) return;
    setProblem(null);
    if (!(await signIn(`Your pick for over ${target.over} needs a fan account.`))) return;
    const open = match.getState().feed?.openPrediction ?? target;
    if (keyOf(open) !== keyOf(target)) {
      setProblem(`Over ${target.over} has started. Please pick again for over ${open.over}.`);
      return;
    }
    setBusy(true);
    await postJson(
      matchPath('/predictions'),
      { innings: target.innings, over: target.over, bucket: chosen },
      { 'x-expected-cycle': String(target.cycleId) },
    ).catch((error) => setProblem(messageOf(error)));
    // Whatever the reply was, or if it was lost, the server knows which pick counts.
    await queries.invalidateQueries({ queryKey: PICKS });
    setBusy(false);
  };

  return (
    <section className="predict" aria-labelledby="predict-heading">
      <h2 id="predict-heading">
        {name} <span>· Pick total runs</span>
      </h2>
      {locked ? (
        <p className="receipt" role="status">
          <CheckIcon />
          <span>
            <strong>{bucketText(locked.bucket)} runs</strong> locked in. It is scored when the over
            ends.
          </span>
        </p>
      ) : (
        <form onSubmit={lockIn}>
          <fieldset className="buckets" disabled={!isLive || busy}>
            <legend className="visually-hidden">Total runs in {name}</legend>
            {BUCKETS.map((bucket) => (
              <label key={bucket}>
                <input
                  type="radio"
                  name="bucket"
                  value={bucket}
                  checked={chosen === bucket}
                  onChange={() => {
                    setProblem(null);
                    setChoice({ over: keyOf(target), bucket });
                  }}
                />
                <span>{bucketText(bucket)}</span>
              </label>
            ))}
          </fieldset>
          {chosen && isLive && (
            <button type="submit" className="button" disabled={busy}>
              {busy ? 'Locking in…' : `Lock in ${bucketText(chosen)}`}
            </button>
          )}
          <p className="hint">
            {isLive
              ? 'Pick locks on the first delivery. One pick per over: 10 points for the right range, 3 for the one next to it.'
              : 'Picks open again when you are back live.'}
          </p>
        </form>
      )}
      {problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
      <EarlierPicks picks={picks} feed={feed} />
    </section>
  );
}
