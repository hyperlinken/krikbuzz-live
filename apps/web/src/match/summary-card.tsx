import type { InningsSummary } from '@krikbuzz/contracts';
import { SourceTag } from '../ui/marks.tsx';

/** The three highlights written when an innings ends. */
export function SummaryCard({ summary }: { summary: InningsSummary }) {
  return (
    <div className="summary">
      <p className="summary-head">
        <strong>{summary.headline}</strong> <SourceTag source={summary.source} />
      </p>
      <ul>
        {summary.highlights.map((highlight) => (
          <li key={highlight}>{highlight}</li>
        ))}
      </ul>
    </div>
  );
}
