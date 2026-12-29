import { sourceLabel, type SourceNames } from "../../lib/sourceLabel";
import { formatDuration, KIND_META, kindColors } from "../../lib/kindPalette";
import type { EngagementReport } from "../../lib/localDays";

/** Top provenances. The same episode can appear twice, at two depths — that's
 *  the point of splitting `watch` from `listen`, so it isn't merged away. */
export function TopSources({
  report,
  names,
}: {
  report: EngagementReport;
  names: SourceNames;
}) {
  const colors = kindColors();
  const rows = report.topSources.slice(0, 8);
  const max = Math.max(...rows.map((r) => r.engagedMs), 1);

  return (
    <ul className="flex flex-col gap-2">
      {rows.map((row) => (
        <li key={`${row.source}:${row.kind}`} className="flex flex-col gap-1">
          <div className="flex items-baseline gap-2 text-sm">
            <span className="truncate text-text">
              {sourceLabel(row.source, names)}
            </span>
            <span className="shrink-0 text-xs text-muted">
              {KIND_META[row.kind].label}
            </span>
            <span className="ml-auto shrink-0 tabular-nums text-muted">
              {formatDuration(row.engagedMs)}
            </span>
          </div>
          <div
            className={"h-1.5 w-full overflow-hidden rounded-full bg-surface-2"}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${(row.engagedMs / max) * 100}%`,
                background: colors[row.kind],
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
