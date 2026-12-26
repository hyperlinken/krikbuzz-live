import type { InningsCard, InningsSummary, Scorecard, Team } from '@krikbuzz/contracts';
import { formatOvers, formatRate, runRate } from '@krikbuzz/cricket';
import { ordinal, plural, teamOf } from '../lib/format.ts';
import type { Feed } from '../live/feed.ts';
import { Empty } from '../ui/notice.tsx';
import { SummaryCard } from './summary-card.tsx';

const strikeRate = (runs: number, balls: number) =>
  balls === 0 ? '–' : ((runs * 100) / balls).toFixed(1);

function Batting({ card, team }: { card: InningsCard; team: Team }) {
  const waiting = team.players.filter(({ id }) => !card.batters.some((batter) => batter.id === id));
  const extras = card.wides + card.noBalls;
  return (
    <>
      <table className="card-table">
        <caption className="visually-hidden">{team.name} batting</caption>
        <thead>
          <tr>
            <th scope="col">Batter</th>
            <th scope="col">
              <abbr title="Runs">R</abbr>
            </th>
            <th scope="col">
              <abbr title="Balls faced">B</abbr>
            </th>
            <th scope="col">
              <abbr title="Fours">4s</abbr>
            </th>
            <th scope="col">
              <abbr title="Sixes">6s</abbr>
            </th>
            <th scope="col">
              <abbr title="Strike rate">SR</abbr>
            </th>
          </tr>
        </thead>
        <tbody>
          {card.batters.map((batter) => (
            <tr key={batter.id}>
              <th scope="row">
                {batter.name}
                <span className="how-out">
                  {batter.dismissal ? `b ${batter.dismissal.bowler}` : 'not out'}
                </span>
              </th>
              <td>
                <strong>{batter.runs}</strong>
              </td>
              <td>{batter.balls}</td>
              <td>{batter.fours}</td>
              <td>{batter.sixes}</td>
              <td>{strikeRate(batter.runs, batter.balls)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="card-lines">
        <div>
          <dt>Extras</dt>
          <dd>
            {extras} ({plural(card.wides, 'wide')}, {plural(card.noBalls, 'no-ball')})
          </dd>
        </div>
        {waiting.length > 0 && (
          <div>
            <dt>{card.closed ? 'Did not bat' : 'Yet to bat'}</dt>
            <dd>{waiting.map(({ name }) => name).join(', ')}</dd>
          </div>
        )}
        {card.fallOfWickets.length > 0 && (
          <div>
            <dt>Fall of wickets</dt>
            <dd>
              {card.fallOfWickets
                .map((fall) => `${fall.runs}/${fall.wicket} ${fall.batter} (${fall.overs})`)
                .join(', ')}
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}

function Bowling({ card, team }: { card: InningsCard; team: Team }) {
  return (
    <table className="card-table">
      <caption className="visually-hidden">{team.name} bowling</caption>
      <thead>
        <tr>
          <th scope="col">Bowler</th>
          <th scope="col">
            <abbr title="Overs">O</abbr>
          </th>
          <th scope="col">
            <abbr title="Runs conceded">R</abbr>
          </th>
          <th scope="col">
            <abbr title="Wickets">W</abbr>
          </th>
          <th scope="col">
            <abbr title="Wides and no-balls">Ex</abbr>
          </th>
          <th scope="col">
            <abbr title="Runs conceded per over">Econ</abbr>
          </th>
        </tr>
      </thead>
      <tbody>
        {card.bowlers.map((bowler) => (
          <tr key={bowler.id}>
            <th scope="row">{bowler.name}</th>
            <td>{formatOvers(bowler.legalBalls)}</td>
            <td>{bowler.runs}</td>
            <td>
              <strong>{bowler.wickets}</strong>
            </td>
            <td>{bowler.extras}</td>
            <td>{formatRate(runRate(bowler.runs, bowler.legalBalls), bowler.legalBalls)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Both innings, with the one in progress first. */
export function InningsTables(props: {
  scorecard: Scorecard;
  teams: Team[];
  summaries?: InningsSummary[];
}) {
  return props.scorecard.innings.toReversed().map((card) => {
    const batting = teamOf(props.teams, card.battingTeam);
    const summary = props.summaries?.find(
      ({ cycleId, innings }) => cycleId === props.scorecard.cycleId && innings === card.innings,
    );
    return (
      <section key={card.innings} className="innings-card">
        <h3>
          <span>
            {batting.name} <small>{ordinal(card.innings)} innings</small>
          </span>
          <span className="innings-total">
            {card.runs}/{card.wickets} <small>({formatOvers(card.legalBalls)})</small>
          </span>
        </h3>
        {summary && <SummaryCard summary={summary} />}
        <Batting card={card} team={batting} />
        <Bowling card={card} team={teamOf(props.teams, card.bowlingTeam)} />
      </section>
    );
  });
}

export function ScorecardPanel({ feed }: { feed: Feed }) {
  return (
    <>
      <h2 className="visually-hidden">Scorecard</h2>
      {feed.scorecard ? (
        <InningsTables scorecard={feed.scorecard} teams={feed.teams} summaries={feed.summaries} />
      ) : (
        <Empty title="No balls yet">
          <p>The scorecard fills in from the first delivery.</p>
        </Empty>
      )}
    </>
  );
}
