import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/instances";
import { usePageSnapshot } from "../../lib/usePageSnapshot";
import { useLocalDay } from "../../lib/useLocalDay";
import { toSaviError, type SaviError } from "../../lib/saviError";
import {
  currentStreak,
  foldToLocalDays,
  foldToLocalHours,
  localDayOf,
  startOfLocalDay,
  type EngagementReport,
  type LocalDay,
  type LocalHour,
} from "../../lib/localDays";

/** Days of history to fetch regardless of the selected range.
 *
 *  The streak is computed by walking backwards through the loaded days, so it
 *  can only ever be as long as the window it is given — defaulting the view to
 *  "Today" would otherwise cap the Streak card at 1 and quietly under-report
 *  it. The calendar uses the same independent 90-day history. */
const STREAK_WINDOW_DAYS = 90;

export function useEngagementReport(lang: string, rangeDays: number) {
  const { timeZone, start: todayStart } = useLocalDay();
  const dayKey = JSON.stringify([lang, timeZone, todayStart]);
  const [report, setReport] = usePageSnapshot<EngagementReport | null>(
    "report:" + dayKey + ":" + rangeDays,
    null,
  );
  const [error, setError] = useState<SaviError | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  // The window is derived from the viewer's own local midnights, then sent as
  // UTC instants — "the last 30 days" is a calendar idea, and the calendar
  // lives on this side.
  const { fromMs, toMs } = useMemo(
    () => ({
      fromMs: startOfLocalDay(todayStart, timeZone, 1 - rangeDays),
      toMs: startOfLocalDay(todayStart, timeZone, 1),
    }),
    [todayStart, timeZone, rangeDays],
  );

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
  const [streakDays, setStreakDays] = usePageSnapshot<LocalDay[]>(
    "streak:" + dayKey,
    [],
  );
  useEffect(() => {
    let cancelled = false;

    const from = startOfLocalDay(todayStart, timeZone, 1 - STREAK_WINDOW_DAYS);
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
      .catch(() => {
        // Show the report without a streak when it is unavailable.
      });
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
              code: "engagement_unloadable",
            }),
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lang, fromMs, toMs, retry]);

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

  const windowTotal = days.reduce((n, d) => n + d.totalMs, 0);
  const today = localDayOf(Date.now(), timeZone);
  // From its own window — see the effect above.
  const streak = currentStreak(
    streakDays.length > 0 ? streakDays : days,
    today,
  );
  return {
    report,
    error,
    loading,
    retryReport: () => setRetry((n) => n + 1),
    days,
    hours,
    streakDays,
    streak,
    windowTotal,
    importedByDay,
    importedTotal,
  };
}
