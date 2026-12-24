// The learning-time tab of Stats (SV-22), rendering SV-21's engagement data.
//
// Every "day" on this screen is computed client-side by localDays.ts — the
// cloud only ever returns UTC buckets. See
// docs/cloud-api/get-stats-engagement.md.

import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useAppLang } from "../lib/appLang";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api, daemonApi } from "../lib/instances";
import {
  buildSourceNames,
  EMPTY_SOURCE_NAMES,
  sourceLabel,
  type SourceNames,
} from "../lib/sourceLabel";
import {
  formatDuration,
  KIND_FIELD,
  KIND_META,
  kindColors,
} from "../lib/kindPalette";
import type { ActivityKind } from "../lib/engagementClock";
import {
  currentStreak,
  currentTimeZone,
  foldToLocalDays,
  foldToLocalHours,
  KIND_ORDER,
  localDayOf,
  startOfLocalDay,
  type EngagementReport,
  type LocalDay,
  type LocalHour,
} from "../lib/localDays";
import FaultNotice from "./FaultNotice";

/** Days of history to fetch regardless of the selected range.
 *
 *  The streak is computed by walking backwards through the loaded days, so it
 *  can only ever be as long as the window it is given — defaulting the view to
 *  "Today" would otherwise cap the Streak card at 1 and quietly under-report
 *  it. One request serves both: the fetch covers this much, the charts show
 *  the selected slice. */
const STREAK_WINDOW_DAYS = 30;

const RANGES = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
] as const;

export default function EngagementStats() {
  const lang = useAppLang();
  // Today by default: the first question on opening Stats is "how am I doing
  // right now", and a 30-day view answers a slower one. The narrower window is
  // also the cheaper fetch.
  const [rangeDays, setRangeDays] = useState<number>(1);
  const [report, setReport] = useState<EngagementReport | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [loading, setLoading] = useState(true);

  const timeZone = useMemo(() => currentTimeZone(), []);
  // Names for the "where the time went" rows. One shot, best-effort: web has
  // no daemon, and sourceLabel degrades to a platform-and-id label there.
  const [names, setNames] = useState<SourceNames>(EMPTY_SOURCE_NAMES);
  useEffect(() => {
    if (!daemonApi.hasBaseUrl) return;
    let alive = true;
    daemonApi
      .getEpisodes()
      .then((r) => {
        if (alive) setNames(buildSourceNames(r.episodes));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // The window is derived from the viewer's own local midnights, then sent as
  // UTC instants — "the last 30 days" is a calendar idea, and the calendar
  // lives on this side.
  const { fromMs, toMs, todayStart } = useMemo(() => {
    const now = Date.now();
    const start = startOfLocalDay(now, timeZone);
    const from = startOfLocalDay(
      start - (rangeDays - 1) * 24 * 3_600_000,
      timeZone,
    );
    // Tomorrow's local midnight, found by stepping past any DST shift and
    // re-snapping — a fixed +24h lands an hour early or late twice a year.
    const end = startOfLocalDay(start + 26 * 3_600_000, timeZone);
    return { fromMs: from, toMs: end, todayStart: start };
  }, [rangeDays, timeZone]);

  // The streak reads its OWN window, not the selected one.
  //
  // It is computed by walking backwards through loaded days, so it can only be
  // as long as the window it is given — with the view defaulting to "Today",
  // sharing the display request would cap the Streak card at 1. Widening the
  // display request instead would have been worse: `totals` and `topSources`
  // are computed server-side over whatever window is asked for, so "Where the
  // time went" would have reported 30 days under a heading that says today.
  //
  // Keyed on the DAY, not the range, so switching 7d/30d/90d never refetches
  // it — this runs once per day per language.
  const [streakDays, setStreakDays] = useState<LocalDay[]>([]);
  useEffect(() => {
    let cancelled = false;
    const from = startOfLocalDay(
      todayStart - (STREAK_WINDOW_DAYS - 1) * 24 * 3_600_000,
      timeZone,
    );
    api
      .engagementStats({ lang: lang || undefined, fromMs: from, toMs })
      .then((r) => {
        if (cancelled) return;
        setStreakDays(
          foldToLocalDays(r.buckets, {
            timeZone,
            fillFrom: from,
            fillTo: toMs,
          }),
        );
      })
      // A missing streak is a blank card, not an error state.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lang, todayStart, toMs, timeZone]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .engagementStats({ lang: lang || undefined, fromMs, toMs })
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setError(
            toSaviError(e, {
              component: "ui.engagementStats",
              code: "save_failed",
            }),
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lang, fromMs, toMs]);

  const days = useMemo<LocalDay[]>(
    () =>
      report
        ? foldToLocalDays(report.buckets, {
            timeZone,
            fillFrom: fromMs,
            fillTo: toMs,
          })
        : [],
    [report, timeZone, fromMs, toMs],
  );
  const importedByDay = useMemo(
    () =>
      new Map((report?.importedDays ?? []).map((d) => [d.date, d.estimatedMs])),
    [report],
  );
  const importedTotal = days.reduce(
    (total, day) => total + (importedByDay.get(day.day) ?? 0),
    0,
  );
  // Today's own hours. Computed unconditionally — this sits above the early
  // returns below because a hook behind a branch is a hook that sometimes
  // doesn't run.
  const hours = useMemo<LocalHour[]>(
    () => (report ? foldToLocalHours(report.buckets, todayStart, toMs) : []),
    [report, todayStart, toMs],
  );

  if (loading && !report) {
    return <Panel>Loading…</Panel>;
  }
  if (error) {
    return (
      <Panel>
        {error ? (
          <FaultNotice fault={error} />
        ) : (
          "Couldn't load your learning time."
        )}
      </Panel>
    );
  }

  const windowTotal = days.reduce((n, d) => n + d.totalMs, 0);
  const today = localDayOf(Date.now(), timeZone);
  // From its own window — see the effect above.
  const streak = currentStreak(
    streakDays.length > 0 ? streakDays : days,
    today,
  );
  const activeDays = days.filter((d) => d.totalMs > 0).length;
  const isToday = rangeDays === 1;
  const activeHours = hours.filter((h) => h.totalMs > 0).length;
  const peakHour = hours.reduce<LocalHour | null>(
    (best, h) =>
      h.totalMs > 0 && (best === null || h.totalMs > best.totalMs) ? h : best,
    null,
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r.days}
              type="button"
              onClick={() => setRangeDays(r.days)}
              aria-pressed={rangeDays === r.days}
              className={
                "min-h-9 rounded-[10px] border px-3 text-sm " +
                "transition-colors " +
                (rangeDays === r.days
                  ? "border-accent bg-accent-dim text-accent"
                  : "border-border text-muted hover:bg-surface-2 " +
                    "hover:text-text")
              }
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Today collapses the two multi-day figures — a one-day average is the
          total restated, and "1 / 1 days active" says nothing. Hours active is
          the analogous shape at this resolution. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label={isToday ? "Today" : "Total"}
          value={formatDuration(windowTotal)}
        />
        {isToday ? (
          <Stat
            label="Hours active"
            value={activeHours === 0 ? "—" : `${activeHours} / 24`}
          />
        ) : (
          <Stat
            label="Daily average"
            value={formatDuration(
              days.length > 0 ? windowTotal / days.length : 0,
            )}
          />
        )}
        {isToday ? (
          <Stat
            label="Busiest hour"
            value={
              peakHour === null
                ? "—"
                : `${String(peakHour.hour).padStart(2, "0")}:00`
            }
          />
        ) : (
          <Stat label="Days active" value={`${activeDays} / ${days.length}`} />
        )}
        <Stat
          label="Streak"
          value={streak === 0 ? "—" : `${streak} day${streak === 1 ? "" : "s"}`}
        />
      </div>

      {windowTotal + importedTotal === 0 ? (
        <Panel>
          {isToday
            ? "Nothing recorded today yet. Watching with the extension, or " +
              "re-listening to an episode, starts filling this in."
            : "No learning time recorded in this window yet. Watching with " +
              "the extension, or re-listening to an episode, starts filling " +
              "this in."}
        </Panel>
      ) : (
        <>
          {/* One bar answers nothing, so Today is charted by HOUR — which also
              answers the question someone actually has about today: when did I
              do it, and is there still room left in the evening. */}
          {importedTotal > 0 && (
            <p
              className={
                "rounded-card border border-border bg-surface p-3 text-sm " +
                "text-muted"
              }
            >
              {formatDuration(importedTotal)} imported runtime estimate. Netflix
              supplies dates, so this time is excluded from hourly activity,
              streaks, and measured engagement.
            </p>
          )}
          <Card
            title={
              isToday
                ? "Engaged time by hour"
                : "Measured and imported time per day"
            }
          >
            {isToday ? (
              <HourlyChart hours={hours} />
            ) : (
              <DailyChart days={days} importedByDay={importedByDay} />
            )}
            {!isToday && importedTotal > 0 && (
              <p className="text-xs text-muted">
                Gray bars: imported runtime estimates
              </p>
            )}
          </Card>
          {windowTotal > 0 && (
            <Card
              title="How that time was spent"
              hint="ordered deepest to shallowest"
            >
              <DepthMix days={days} />
            </Card>
          )}
          {report && report.topSources.length > 0 && (
            <Card title="Where the time went">
              <TopSources report={report} names={names} />
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={
        "rounded-card border border-dashed border-border bg-surface p-8 " +
        "text-center text-[15px] text-muted"
      }
    >
      {children}
    </div>
  );
}

function Card({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-card border border-border bg-surface p-4">
      <h2 className="text-sm font-medium text-muted">
        {title}
        {hint && <span className="ml-2 font-normal text-muted/70">{hint}</span>}
      </h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card border border-border bg-surface p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

/** Stacked daily totals. Bars stack in depth order, deepest at the bottom. */
/** Today, by local hour. Stacked in the same depth order as the daily chart,
 *  so the two read identically apart from their axis.
 *
 *  All 24 hours are drawn even when empty: the gaps ARE the information at
 *  this resolution — "I did nothing after 15:00" is the thing worth seeing,
 *  and a chart that omits empty hours hides exactly that. */
function HourlyChart({ hours }: { hours: LocalHour[] }) {
  const colors = kindColors();
  const data = hours.map((h) => ({
    hour: h.hour,
    label: String(h.hour).padStart(2, "0"),
    ...Object.fromEntries(
      KIND_ORDER.map((k) => [k, h.byKind[KIND_FIELD[k]] / 60_000]),
    ),
    totalMs: h.totalMs,
  }));

  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <XAxis
            dataKey="label"
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={{ stroke: "var(--color-border)" }}
            tickLine={false}
            interval={2}
            height={40}
            label={{
              value: "hour of your day",
              position: "insideBottom",
              offset: 0,
              fill: "var(--color-muted)",
              fontSize: 11,
            }}
          />
          <YAxis
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={58}
            label={{
              value: "engaged time",
              angle: -90,
              position: "insideLeft",
              fill: "var(--color-muted)",
              fontSize: 11,
              style: { textAnchor: "middle" },
            }}
            tickFormatter={(m: number) =>
              m >= 60 ? `${Number((m / 60).toFixed(1))}h` : `${Math.round(m)}m`
            }
          />
          <Tooltip
            cursor={{ fill: "var(--color-surface-2)" }}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0].payload as { totalMs: number };
              if (row.totalMs === 0) return null;
              return (
                <div
                  className={
                    "rounded-[10px] border border-border bg-surface-2 p-2 " +
                    "text-xs shadow-lg"
                  }
                >
                  <div className="mb-1 font-medium text-text">{label}:00</div>
                  {[...payload]
                    .reverse()
                    .filter((p) => (p.value as number) > 0)
                    .map((p) => (
                      <div
                        key={p.dataKey as string}
                        className="flex items-center gap-2"
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ background: p.color }}
                        />
                        <span className="text-muted">
                          {KIND_META[p.dataKey as ActivityKind]?.label ??
                            String(p.dataKey)}
                        </span>
                        <span className="ml-auto tabular-nums text-text">
                          {formatDuration((p.value as number) * 60_000)}
                        </span>
                      </div>
                    ))}
                  <div
                    className={
                      "mt-1 border-t border-border pt-1 text-right " +
                      "tabular-nums text-text"
                    }
                  >
                    {formatDuration(row.totalMs)}
                  </div>
                </div>
              );
            }}
          />
          {KIND_ORDER.map((kind) => (
            <Bar key={kind} dataKey={kind} stackId="h" fill={colors[kind]} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function DailyChart({
  days,
  importedByDay,
}: {
  days: LocalDay[];
  importedByDay: ReadonlyMap<string, number>;
}) {
  const colors = kindColors();
  const data = days.map((d) => ({
    day: d.day,
    label: d.day.slice(5), // MM-DD — the year is never in question here
    ...Object.fromEntries(
      KIND_ORDER.map((k) => [k, d.byKind[KIND_FIELD[k]] / 60_000]),
    ),
    imported: (importedByDay.get(d.day) ?? 0) / 60_000,
    totalMs: d.totalMs + (importedByDay.get(d.day) ?? 0),
  }));

  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
          <XAxis
            dataKey="label"
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={{ stroke: "var(--color-border)" }}
            tickLine={false}
            interval="preserveStartEnd"
            minTickGap={16}
            height={40}
            label={{
              value: "day (your local time)",
              position: "insideBottom",
              offset: 0,
              fill: "var(--color-muted)",
              fontSize: 11,
            }}
          />
          <YAxis
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={58}
            label={{
              value: "time",
              angle: -90,
              position: "insideLeft",
              fill: "var(--color-muted)",
              fontSize: 11,
              style: { textAnchor: "middle" },
            }}
            // Round-to-hours hid the difference between 1h00 and 1h50, and a
            // narrow axis clipped the label; one decimal fits and reads right.
            tickFormatter={(m: number) =>
              m >= 60 ? `${Number((m / 60).toFixed(1))}h` : `${Math.round(m)}m`
            }
          />
          <Tooltip
            cursor={{ fill: "var(--color-surface-2)" }}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0].payload as { totalMs: number };
              return (
                <div
                  className={
                    "rounded-[10px] border border-border bg-surface-2 p-2 " +
                    "text-xs shadow-lg"
                  }
                >
                  <div className="mb-1 font-medium text-text">{label}</div>
                  {[...payload]
                    .reverse()
                    .filter((p) => (p.value as number) > 0)
                    .map((p) => (
                      <div
                        key={p.dataKey as string}
                        className="flex items-center gap-2"
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ background: p.color }}
                        />
                        <span className="text-muted">
                          {p.dataKey === "imported"
                            ? "Imported (estimate)"
                            : KIND_META[p.dataKey as ActivityKind].label}
                        </span>
                        <span className="ml-auto tabular-nums text-text">
                          {formatDuration((p.value as number) * 60_000)}
                        </span>
                      </div>
                    ))}
                  <div
                    className={
                      "mt-1 border-t border-border pt-1 text-right " +
                      "tabular-nums text-text"
                    }
                  >
                    {formatDuration(row.totalMs)}
                  </div>
                </div>
              );
            }}
          />
          {KIND_ORDER.map((kind) => (
            <Bar
              key={kind}
              dataKey={kind}
              stackId="k"
              fill={colors[kind]}
              radius={0}
            />
          ))}
          <Bar
            dataKey="imported"
            stackId="k"
            fill="var(--color-muted)"
            fillOpacity={0.5}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** One 100%-wide stacked bar. A pie would be worse: five slices, several tiny,
 *  and the ordering (the depth ladder) is the message. */
function DepthMix({ days }: { days: LocalDay[] }) {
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

/** Top provenances. The same episode can appear twice, at two depths — that's
 *  the point of splitting `watch` from `listen`, so it isn't merged away. */
function TopSources({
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
