import { guardAccount } from "../../lib/accountSubject";
import {
  retainOlderHistory,
  streakWindow,
  type WindowResult,
} from "../../lib/streakWindow";
import { withRequestTimeout } from "../../lib/requestTimeout";
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePendingDays } from "./usePendingDays";
import { api } from "../../lib/instances";
import { usePageSnapshot } from "../../lib/usePageSnapshot";
import { useLocalDay } from "../../lib/useLocalDay";
import { toSaviError, type SaviError } from "../../lib/saviError";
import {
  foldToLocalDays,
  foldToLocalHours,
  localDayOf,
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
  const [request, setRequest] = useState(0);
  const [checking, setChecking] = useState(true);
  const refresh = useCallback(() => {
    setChecking(true);
    setRequest((n) => n + 1);
    setRetry((n) => n + 1);
  }, []);
  const pending = usePendingDays(lang, timeZone, todayStart, request, refresh);
  function retryStreak() {
    if (!checking) setRequest((n) => n + 1);
  }
  const streakDays = history?.days ?? [];
  useEffect(() => {
    let active = true;
    let offline = false;
    let reading: Map<string, number> | undefined;
    const guard = guardAccount(api);
    setChecking(true);
    void streakWindow(todayStart, timeZone, async (fromMs, toMs) => {
      guard();
      if (!active) throw Error();
      const result = await withRequestTimeout((signal) =>
        api.engagementStats({
          lang: lang || undefined,
          fromMs,
          toMs,
          signal,
          includeReading: toMs > todayStart && (!lang || lang === "ja"),
        }),
      );
      guard();
      if (result.offline) {
        if (toMs <= todayStart) throw Error("Older history is offline");
        offline = true;
      }
      if (toMs > todayStart && result.readingWordEncounters) {
        reading = new Map();
        for (const {
          bucketStartMs: at,
          count,
        } of result.readingWordEncounters) {
          if (
            at < fromMs ||
            at >= toMs ||
            !Number.isSafeInteger(at) ||
            !Number.isSafeInteger(count) ||
            count <= 0
          )
            continue;
          const day = localDayOf(at, timeZone);
          reading.set(day, (reading.get(day) ?? 0) + count);
        }
      }
      return result.buckets;
    })
      .then((result) => {
        if (!active) return;
        guard();
        markFailed(offline ? dayKey : "");
        if (offline && history) return;
        saveHistory(retainOlderHistory({ ...result, reading }, history));
      })
      .catch(() => {
        if (active) markFailed(dayKey);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [lang, dayKey, todayStart, timeZone, request, saveHistory]);

  useEffect(() => {
    let cancelled = false;
    const guard = guardAccount(api);
    setLoading(true);
    setError(null);
    withRequestTimeout((signal) =>
      api.engagementStats({ lang: lang || undefined, fromMs, toMs, signal }),
    )
      .then((r) => {
        guard();
        if (!cancelled)
          setReport(r.offline && report ? { ...report, offline: true } : r);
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
  }, [lang, fromMs, toMs, retry, setReport]);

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
    : failed === dayKey && !checking
      ? "Unavailable"
      : "Loading…";
  return {
    history,
    dayKey,
    todayStart,
    toMs,
    failed,
    retryStreak,
    checking: checking || pending.loading,
    pendingDays: pending.days,
    queueUnavailable: pending.unavailable,
    streakLabel,
    report,
    error,
    loading,
    retryReport: () => {
      setRetry((n) => n + 1);
      if (failed === dayKey || history?.olderUnavailable) retryStreak();
    },
    days,
    hours,
    streakDays,
    streak,
    windowTotal,
    importedByDay,
    importedTotal,
  };
}
