import type { StoredBall, Team } from '@krikbuzz/contracts';
import { ballNumber, describeBall } from '@krikbuzz/cricket';
import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { messageOf } from '../lib/api.ts';
import { ordinal, plural, teamOf } from '../lib/format.ts';
import { HEADER_HEIGHT, scrollToTop, useScrolledPast } from '../lib/scrolled-past.ts';
import { useLive, useLiveMatch } from '../live/context.tsx';
import type { Feed, Recap } from '../live/feed.ts';
import { recapText } from '../match/announcer.tsx';
import { SummaryCard } from '../match/summary-card.tsx';
import { CloseIcon, UpIcon } from '../ui/icons.tsx';
import { BallMark, SourceTag } from '../ui/marks.tsx';
import { Empty, Problem } from '../ui/notice.tsx';

/** The recap leaves by itself once this many balls have gone by since the fan came back. */
const RECAP_STAYS = 15;

interface OverGroup {
  key: string;
  /** Newest first. */
  balls: StoredBall[];
}

const overOf = (ball: StoredBall) => `${ball.cycleId}/${ball.innings}/${ball.over}`;

/** Newest over first, and the newest ball first within each. */
export function groupByOver(balls: StoredBall[]): OverGroup[] {
  const groups: OverGroup[] = [];
  for (const ball of balls.toReversed()) {
    const key = overOf(ball);
    const current = groups.at(-1);
    if (current?.key === key) current.balls.push(ball);
    else groups.push({ key, balls: [ball] });
  }
  return groups;
}

const BallRow = memo(function BallRow(props: {
  ball: StoredBall;
  isNew: boolean;
  wasMissed: boolean;
}) {
  const { ball } = props;
  return (
    <li
      className="ball"
      data-seq={ball.seq}
      data-new={props.isNew || undefined}
      data-missed={props.wasMissed || undefined}
    >
      <span className="ball-number">{ballNumber(ball)}</span>
      <BallMark ball={ball} />
      <div>
        <p className="ball-fact">{describeBall(ball)}</p>
        {ball.commentary.source === 'ai' ? (
          <p className="ball-line">
            <SourceTag source="ai" /> {ball.commentary.text}
          </p>
        ) : (
          <p className="ball-line ball-detail">
            {ball.bowler} to {ball.striker} · ball #{ball.seq}
          </p>
        )}
      </div>
    </li>
  );
});

/** Marks where one innings ends and the next begins, with that innings' summary. */
function InningsBreak({ last, feed }: { last: StoredBall; feed: Feed }) {
  const summary = feed.summaries.find(
    ({ cycleId, innings }) => cycleId === last.cycleId && innings === last.innings,
  );
  return (
    <div className="innings-break">
      <h3>
        {last.cycleId !== feed.cycleId && 'Last game, '}
        {ordinal(last.innings)} innings
      </h3>
      <p>
        {teamOf(feed.teams, last.battingTeam).name} {last.score.runs}/{last.score.wickets} (
        {last.score.overs}){last.result && `. ${last.result.text}.`}
      </p>
      {summary && <SummaryCard summary={summary} />}
    </div>
  );
}

function RecapCard({ recap, onClose }: { recap: Recap; onClose: () => void }) {
  return (
    <div className="recap">
      <p>
        <strong>Back live</strong> {recapText(recap)}
      </p>
      <button type="button" className="icon-button" onClick={onClose}>
        <CloseIcon />
        <span className="visually-hidden">Dismiss</span>
      </button>
    </div>
  );
}

function OverHeading({ last, teams }: { last: StoredBall; teams: Team[] }) {
  return (
    <div className="over-head">
      <h3>Over {last.over}</h3>
      <p>
        {plural(last.overRuns, 'run')} · {last.bowler}
      </p>
      <p className="over-score">
        {teamOf(teams, last.battingTeam).short} {last.score.runs}/{last.score.wickets}
      </p>
    </div>
  );
}

function LoadEarlier() {
  const match = useLiveMatch();
  const [state, setState] = useState<{ busy: boolean; problem?: string }>({ busy: false });
  const load = async () => {
    setState({ busy: true });
    await match.loadEarlier().then(
      () => setState({ busy: false }),
      (error) => setState({ busy: false, problem: messageOf(error) }),
    );
  };
  if (state.problem) return <Problem message={state.problem} onRetry={load} />;
  return (
    <button
      type="button"
      className="button-quiet load-earlier"
      disabled={state.busy}
      onClick={load}
    >
      {state.busy ? 'Loading…' : 'Load earlier balls'}
    </button>
  );
}

export function LiveFeed({ feed }: { feed: Feed }) {
  const { recap } = useLive();
  const match = useLiveMatch();
  const top = useRef<HTMLDivElement>(null);
  const [topRef, isReading] = useScrolledPast(HEADER_HEIGHT);
  const [firstSeen] = useState(feed.lastSeq);

  // While a fan reads older balls, new ones wait, so the text under their eyes never moves.
  const [heldAt, setHeldAt] = useState<number | null>(null);
  if (isReading && heldAt === null) setHeldAt(feed.lastSeq);
  if (!isReading && heldAt !== null) setHeldAt(null);
  const balls = heldAt === null ? feed.balls : feed.balls.filter((ball) => ball.seq <= heldAt);
  const waiting = heldAt === null ? 0 : feed.lastSeq - heldAt;

  // Never while reading, because the list would jump up by the height of the card.
  const recapIsOld = recap !== null && !isReading && feed.lastSeq - recap.to > RECAP_STAYS;
  useEffect(() => {
    if (recapIsOld) match.dismissRecap();
  }, [recapIsOld, match]);

  const gameStart = feed.scorecard?.innings[0]?.overs[0]?.firstSeq ?? 0;
  const groups = groupByOver(balls);
  return (
    <>
      <h2 className="visually-hidden">Ball by ball</h2>
      <div ref={top} className="feed-top">
        <div ref={topRef} />
      </div>
      {waiting > 0 && (
        <button type="button" className="jump" onClick={() => scrollToTop(top.current)}>
          <UpIcon />
          {plural(waiting, 'new ball')} · Jump to live
        </button>
      )}
      {recap && <RecapCard recap={recap} onClose={() => match.dismissRecap()} />}
      {feed.previousGame && (
        <p className="last-game">
          <strong>Last game</strong> {feed.previousGame.text}.
        </p>
      )}
      {groups.length === 0 && (
        <Empty title="No balls yet">
          <p>The first delivery appears here the moment it is bowled.</p>
        </Empty>
      )}
      {groups.map(({ key, balls: [last, ...rest] }, index) => {
        const above = groups[index - 1]?.balls[0];
        if (!last) return null;
        const startsInnings =
          above && (above.innings !== last.innings || above.cycleId !== last.cycleId);
        return (
          <Fragment key={key}>
            {startsInnings && <InningsBreak last={last} feed={feed} />}
            <section className="over">
              <OverHeading last={last} teams={feed.teams} />
              <ul className="balls">
                {[last, ...rest].map((ball) => (
                  <BallRow
                    key={ball.seq}
                    ball={ball}
                    isNew={ball.seq > firstSeen}
                    wasMissed={recap !== null && ball.seq >= recap.from && ball.seq <= recap.to}
                  />
                ))}
              </ul>
            </section>
          </Fragment>
        );
      })}
      {(feed.balls[0]?.seq ?? 0) > gameStart && <LoadEarlier />}
      <p className="fine-print">
        This is a simulated match. Both teams and every player are fictional.
      </p>
    </>
  );
}
