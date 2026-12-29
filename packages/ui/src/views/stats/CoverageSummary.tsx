import MetricCard from "../MetricCard";
import type { WordsSummary } from "../../lib/types";

/** Gain periods, newest-first. `days: 1` means "since local midnight", not
 *  "the last 24 hours" — see `windows` below. */
export const GAIN_PERIODS = [1, 7, 30, 90] as const;

/** The headline row, mirroring the Learning Time tab's Total/Streak strip so
 *  the two tabs answer their first question the same way — followed by the
 *  movement row, which answers the second one ("am I getting anywhere?").
 *
 *  Totals and gains are deliberately separate rows rather than one row with
 *  badges: they answer different questions, and only one of them has a period
 *  to choose. */
interface GainWindow {
  days: number;
  label: string;
  fromMs: number;
}

export function Summary({
  summary,
  windows,
  selectedDays,
  onSelectDays,
}: {
  summary: WordsSummary;
  windows: GainWindow[];
  selectedDays?: number;
  onSelectDays(days: number): void;
}) {
  const { known, wordBox, new: seenOnce } = summary;
  // Defensive despite the type saying otherwise: `WordsSummary` describes the
  // CONTRACT, not what a running server actually sent. `dev-local.sh` reuses a
  // cloud already serving on :8080, so an app can outlive the process it talks
  // to by several releases — and a `gains.find` on a payload that predates the
  // field is an exception during render, which unmounts the entire app.
  const gains = summary.gains ?? [];
  // The server echoes each cutoff back; this side owns what it MEANS.
  const gainFor = (w: GainWindow) =>
    gains.find((g) => g.fromMs === w.fromMs) ?? null;
  // Default to the shortest window that shows any movement at all. Landing on
  // a row of zeroes reads as "you did nothing" when it usually means "not
  // today" — and the founder's reason for wanting 1d was to see today's
  // progress, which is only motivating when there is some.
  const firstNonEmpty = windows.find((w) => {
    const g = gainFor(w);
    return g !== null && g.known + g.wordBox + g.new > 0;
  });
  const windowDays =
    selectedDays ?? firstNonEmpty?.days ?? windows.at(-1)?.days;
  const active = windows.find((w) => w.days === windowDays) ?? null;
  const gain = active === null ? null : gainFor(active);
  const tracked = known + wordBox + seenOnce;

  return (
    <div className="flex flex-col gap-3">
      <div className="word-breakdown">
        <div>
          <small>WORD PROGRESS</small>
          <p>
            <strong>{tracked.toLocaleString()}</strong> words tracked
          </p>
          <div className="word-bar" aria-hidden="true">
            {[known, wordBox, seenOnce].map((count, i) => (
              <span key={i} style={{ flexGrow: count }} />
            ))}
          </div>
        </div>
        <MetricCard
          className="min-w-fit flex-1"
          label="Known"
          value={known}
          title={"Every meaning holds for at least 21 days."}
        />
        <MetricCard
          className="min-w-fit flex-1"
          label="Learning"
          value={wordBox}
          title={
            "Met more than once, or flagged/mined, but not yet holding for " +
            "21 days. Most of an active vocabulary lives here."
          }
        />
        <MetricCard
          className="min-w-fit flex-1"
          label="Seen"
          value={seenOnce}
          title={
            "A single exposure and no deliberate evidence — first encounters " +
            "that haven't repeated yet."
          }
        />
      </div>

      {gains.length > 0 && (
        <section className="rounded-card border border-border bg-surface p-4">
          <header className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-medium text-muted">Words gained</h2>
            <div
              className="flex w-full flex-wrap gap-1 sm:ml-auto sm:w-auto"
              role="group"
              aria-label="Gain period"
            >
              {[windows.slice(0, 2), windows.slice(2)].map((pair) => (
                <div
                  key={pair[0].days}
                  className={
                    "flex max-w-full flex-[1_1_max-content] flex-wrap gap-1"
                  }
                >
                  {pair.map((w) => (
                    <button
                      key={w.days}
                      type="button"
                      onClick={() => onSelectDays(w.days)}
                      aria-pressed={windowDays === w.days}
                      className={
                        "min-h-12 min-w-fit flex-1 rounded-[10px] border " +
                        "px-2 text-sm transition-colors " +
                        (windowDays === w.days
                          ? "border-accent bg-accent-dim text-accent"
                          : "border-border text-muted hover:bg-surface-2 " +
                            "hover:text-text")
                      }
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </header>

          {gain === null || gain.known + gain.wordBox + gain.new === 0 ? (
            <p className="mt-3 text-sm text-muted">
              {gain === null
                ? "No data for this period."
                : windowDays === 1
                  ? "No new words today."
                  : `No new words in the last ${windowDays} days.`}
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-3">
              <Gain
                label="known"
                value={gain.known}
                color="var(--color-word-known)"
              />
              <Gain
                label="learning"
                value={gain.wordBox}
                color="var(--color-word-learning)"
              />
              <Gain
                label="seen once"
                value={gain.new}
                color="var(--color-word-seen)"
              />
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function Gain({
  label,
  value,
  color,
}: {
  label: string;
  value: number;
  color: string;
}) {
  return (
    <div className="flex min-w-fit flex-1 flex-col gap-0.5">
      <span className="text-sm text-muted">{label}</span>
      <span
        className="text-lg font-semibold tabular-nums"
        style={value > 0 ? { color } : undefined}
      >
        {value > 0 ? `+${value.toLocaleString()}` : "0"}
      </span>
    </div>
  );
}
