import type { LeaderboardRow, Prediction } from '@krikbuzz/contracts';
import { useSession } from '../account/session.tsx';
import { messageOf } from '../lib/api.ts';
import { bucketText, ordinal, plural } from '../lib/format.ts';
import type { Feed } from '../live/feed.ts';
import { useFinalRanks, usePicks, useRanks } from '../live/queries.ts';
import { Empty, Problem, SkeletonRows } from '../ui/notice.tsx';

function RanksTable(props: { caption: string; rows: LeaderboardRow[]; ownId: string | undefined }) {
  return (
    <table className="ranks-table">
      <caption>{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col">
            <abbr title="Rank">#</abbr>
          </th>
          <th scope="col">Fan</th>
          <th scope="col">Exact</th>
          <th scope="col">Points</th>
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.userId} data-own={row.userId === props.ownId || undefined}>
            <td>{row.rank}</td>
            <th scope="row">
              {row.name}
              {row.userId === props.ownId && <span className="you">You</span>}
            </th>
            <td>{row.exactHits}</td>
            <td>
              <strong>{row.points}</strong>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function outcome(pick: Prediction): string {
  if (pick.status === 'pending') return 'Waiting for the over';
  if (pick.status === 'void') return 'Over never bowled, no points';
  return `${plural(pick.actualRuns ?? 0, 'run')}, ${plural(pick.points ?? 0, 'point')}`;
}

function OwnPicks({ picks, feed }: { picks: Prediction[]; feed: Feed }) {
  return (
    <section>
      <h3>Your picks</h3>
      <ul className="own-picks">
        {picks.map((pick) => (
          <li key={`${pick.cycleId}/${pick.innings}/${pick.over}`}>
            <span>
              {pick.cycleId !== feed.cycleId && (
                <em>{pick.cycleId < feed.cycleId ? 'Last game ' : 'Next game '}</em>
              )}
              {ordinal(pick.innings)} innings, over {pick.over}
            </span>
            <strong>{bucketText(pick.bucket)}</strong>
            <span>{outcome(pick)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RanksPanel({ feed }: { feed: Feed }) {
  const { user } = useSession();
  const ranks = useRanks();
  const own = usePicks(user !== null).data;
  const rows = ranks.data?.leaderboard ?? [];
  // A new game starts with nobody ranked, so the last game's table stays up until then.
  const lastGame = feed.previousGame?.cycleId ?? null;
  const final = useFinalRanks(ranks.isSuccess && rows.length === 0 ? lastGame : null).data;

  if (ranks.isPending) return <SkeletonRows rows={5} />;
  if (ranks.isError && !ranks.data) {
    return <Problem message={messageOf(ranks.error)} onRetry={() => void ranks.refetch()} />;
  }
  const isListed = rows.some((row) => row.userId === user?.id);
  return (
    <>
      <h2 className="visually-hidden">Ranks</h2>
      {rows.length > 0 ? (
        <RanksTable
          caption={ranks.data?.cycleId === feed.cycleId ? 'This game' : 'Last game, final'}
          rows={rows}
          ownId={user?.id}
        />
      ) : (
        <Empty title="No points in this game yet">
          <p>Pick the next over. Ranks appear as soon as one with a pick is scored.</p>
        </Empty>
      )}
      {own?.rank && !isListed && (
        <p className="own-rank">
          You are at number <strong>{own.rank.rank}</strong> with{' '}
          <strong>{plural(own.rank.points, 'point')}</strong>.
        </p>
      )}
      {final && final.leaderboard.length > 0 && rows.length === 0 && (
        <RanksTable caption="Last game, final" rows={final.leaderboard} ownId={user?.id} />
      )}
      {own && own.predictions.length > 0 && <OwnPicks picks={own.predictions} feed={feed} />}
    </>
  );
}
