import { guardAccount } from "../../lib/accountSubject";
import { streakWindow, type WindowResult } from "../../lib/streakWindow";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/instances";
import { usePageSnapshot } from "../../lib/usePageSnapshot";
import { useLocalDay } from "../../lib/useLocalDay";
import { toSaviError, type SaviError } from "../../lib/saviError";
import {
  foldToLocalDays,
  foldToLocalHours,
  startOfLocalDay,
  type EngagementReport,
  type LocalDay,
  type LocalHour,
} from "../../lib/localDays";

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

  const [history, saveHistory] = usePageSnapshot<WindowResult | undefined>(
    "streak:" + dayKey,
    undefined,
  );
  const [failed, markFailed] = useState("");
  const [request, retryStreak] = useState(0);
  const streakDays = history?.days ?? [];
  useEffect(() => {
    let active = true;
    const guard = guardAccount(api);
    markFailed("");
    void streakWindow(todayStart, timeZone, async (fromMs, toMs) => {
      guard();
      if (!active) throw Error();
      const result = await api.engagementStats({
        lang: lang || undefined,
        fromMs,
        toMs,
      });
      guard();
      return result.buckets;
    })
      .then((result) => {
        if (active) saveHistory(result);
      })
      .catch(() => {
        if (active) markFailed(dayKey);
      });
    return () => {
      active = false;
    };
  }, [lang, dayKey, todayStart, timeZone, request, saveHistory]);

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
  // From its own window — see the effect above.
  const streak = history?.current ?? 0;
  const streakLabel = history
    ? streak +
      (history.lowerBound ? "+" : "") +
      (streak === 1 ? " day" : " days")
    : failed === dayKey
      ? "Unavailable"
      : "Loading…";
  return {
    history,
    dayKey,
    todayStart,
    toMs,
    failed,
    retryStreak,
    streakLabel,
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
