import type { BallEvent, CommentarySource } from '@krikbuzz/contracts';
import { ballChip, ballLabel } from '@krikbuzz/cricket';

type Mark = Pick<BallEvent, 'kind' | 'batRuns'>;

function tone({ kind, batRuns }: Mark): string {
  if (kind === 'bowled') return 'wicket';
  if (batRuns === 6) return 'six';
  if (batRuns === 4) return 'four';
  if (kind !== 'legal') return 'extra';
  return batRuns === 0 ? 'dot' : 'runs';
}

/** The round mark for one delivery. The colour repeats what the text already says. */
export function BallMark({ ball }: { ball: Mark }) {
  return (
    <span className={`mark mark-${tone(ball)}`}>
      <span aria-hidden="true">{ballChip(ball)}</span>
      <span className="visually-hidden">{ballLabel(ball)}</span>
    </span>
  );
}

/** Says who wrote a line, so a fan can always tell the model's words from the score feed's. */
export function SourceTag({ source }: { source: CommentarySource }) {
  return source === 'ai' ? (
    <span className="tag tag-ai" title="Written by AI from this ball's data">
      AI
    </span>
  ) : (
    <span className="tag" title="Written by the score feed">
      Score feed
    </span>
  );
}
