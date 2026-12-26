import type { InningsCard, Team } from '@krikbuzz/contracts';
import { BALLS_PER_INNINGS } from '@krikbuzz/contracts';
import { currentInnings, formatOvers, formatRate, runRate } from '@krikbuzz/cricket';
import type { Ref } from 'react';
import { ordinal, plural, teamOf } from '../lib/format.ts';
import type { Feed } from '../live/feed.ts';
import { BallMark } from '../ui/marks.tsx';

/** What the batting side is up against, in one line. */
function situation(card: InningsCard, bowling: Team, result: string | undefined): string {
  if (result) return result;
  if (card.target === null) {
    return card.closed
      ? `Innings over. ${bowling.name} need ${card.runs + 1} to win.`
      : `v ${bowling.name}`;
  }
  const left = BALLS_PER_INNINGS - card.legalBalls;
  return `Target ${card.target}. Need ${card.target - card.runs} from ${plural(left, 'ball')}.`;
}

function Rates({ card }: { card: InningsCard }) {
  const left = BALLS_PER_INNINGS - card.legalBalls;
  const need = (card.target ?? 0) - card.runs;
  return (
    <p className="rates">
      <span>
        <strong>{formatOvers(card.legalBalls)}</strong> overs
      </span>
      <span>
        <abbr title="Current run rate">CRR</abbr>{' '}
        <strong>{formatRate(runRate(card.runs, card.legalBalls), card.legalBalls)}</strong>
      </span>
      {need > 0 && left > 0 && (
        <span>
          <abbr title="Required run rate">RRR</abbr>{' '}
          <strong>{formatRate(runRate(need, left), left)}</strong>
        </span>
      )}
    </p>
  );
}

function AtTheCrease({ card }: { card: InningsCard }) {
  const pair = card.batters.filter(({ id }) => id === card.strikerId || id === card.nonStrikerId);
  return (
    <ul className="crease" aria-label="At the crease">
      {pair.map(({ id, name, runs, balls }) => (
        <li key={id} data-strike={id === card.strikerId || undefined}>
          <span>
            {name}
            {id === card.strikerId && (
              <>
                <span aria-hidden="true">*</span>
                <span className="visually-hidden"> on strike</span>
              </>
            )}
          </span>{' '}
          <strong>{runs}</strong> <span className="faced">({balls})</span>
        </li>
      ))}
    </ul>
  );
}

function ThisOver({ feed, card }: { feed: Feed; card: InningsCard }) {
  // The last over stays up after it ends, until the first ball of the next one.
  const over = card.overs.at(-1);
  if (!over) return null;
  return (
    <div className="this-over">
      <h2>
        Over {over.over} <span>{over.bowler}</span>
      </h2>
      <p>{plural(over.runs, 'run')}</p>
      <ol className="marks">
        {feed.balls
          .filter((ball) => ball.seq >= over.firstSeq)
          .map((ball) => (
            <li key={ball.seq}>
              <BallMark ball={ball} />
            </li>
          ))}
        {card.freeHit && <li className="free-hit">Free hit next</li>}
      </ol>
    </div>
  );
}

export function Hero({ feed, scoreRef }: { feed: Feed; scoreRef: Ref<HTMLElement> }) {
  const card = currentInnings(feed.scorecard);
  if (!card) {
    return (
      <section className="hero" ref={scoreRef}>
        <div className="hero-inner">
          <h1 className="innings">Krikbuzz Live</h1>
          <p className="situation">The first ball is on its way.</p>
        </div>
      </section>
    );
  }
  const batting = teamOf(feed.teams, card.battingTeam);
  const bowling = teamOf(feed.teams, card.bowlingTeam);
  return (
    <section className="hero" aria-label="Score">
      <div className="hero-inner">
        <div className="hero-score">
          <h1 className="innings">
            {batting.name} <span>{ordinal(card.innings)} innings</span>
          </h1>
          <div className="score-line">
            <p className="score" ref={scoreRef as Ref<HTMLParagraphElement>}>
              <span aria-hidden="true">
                {card.runs}/{card.wickets}
              </span>
              <span className="visually-hidden">
                {card.runs} for {card.wickets}
              </span>
            </p>
            <Rates card={card} />
          </div>
          <p className="situation">{situation(card, bowling, feed.scorecard?.result?.text)}</p>
          <AtTheCrease card={card} />
        </div>
        <ThisOver feed={feed} card={card} />
      </div>
    </section>
  );
}
