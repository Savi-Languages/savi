import {
  formatDuration,
  KIND_FIELD,
  KIND_META,
  kindColors,
} from "../../lib/kindPalette";
import { KIND_ORDER, type LocalDay } from "../../lib/localDays";

/** One 100%-wide stacked bar. A pie would be worse: five slices, several tiny,
 *  and the ordering (the depth ladder) is the message. */
export function DepthMix({ days }: { days: LocalDay[] }) {
  const colors = kindColors();
  const totals = KIND_ORDER.map((kind) => ({
    kind,
    ms: days.reduce((n, d) => n + d.byKind[KIND_FIELD[kind]], 0),
  }));
  const total = totals.reduce((n, t) => n + t.ms, 0);
  if (total === 0) return null;

  return (
    <div className="flex flex-col gap-3">
      <div
        className={"flex h-3 w-full overflow-hidden rounded-full bg-surface-2"}
      >
        {totals.map(
          (t) =>
            t.ms > 0 && (
              <div
                key={t.kind}
                style={{
                  width: `${(t.ms / total) * 100}%`,
                  background: colors[t.kind],
                }}
                title={`${KIND_META[t.kind].label} — ${formatDuration(t.ms)}`}
              />
            ),
        )}
      </div>
      <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {totals
          .filter((t) => t.ms > 0)
          .map((t) => (
            <li key={t.kind} className="flex items-center gap-2 text-sm">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: colors[t.kind] }}
              />
              <span className="text-text">{KIND_META[t.kind].label}</span>
              <span className="truncate text-xs text-muted">
                {KIND_META[t.kind].hint}
              </span>
              <span className="ml-auto shrink-0 tabular-nums text-muted">
                {Math.round((t.ms / total) * 100)}% · {formatDuration(t.ms)}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
