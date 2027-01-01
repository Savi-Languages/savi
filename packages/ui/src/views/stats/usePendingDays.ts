import { useEffect, useState } from "react";
import { api, queue } from "../../lib/instances";
import { guardAccount } from "../../lib/accountSubject";
import { localDayOf, startOfLocalDay } from "../../lib/localDays";
import { withRequestTimeout } from "../../lib/requestTimeout";

// Never merge unsent time into server totals. Even a failed request may
// have reached the server before the client lost the response.
export function usePendingDays(
  lang: string,
  zone: string,
  start: number,
  request: number,
  refresh: () => void,
) {
  const key = JSON.stringify([
    queue.currentScope(),
    lang,
    zone,
    start,
    request,
  ]);
  const [result, set] = useState<{ key: string; days?: Set<string> }>();
  useEffect(() => {
    const from = startOfLocalDay(start, zone, -89);
    const to = startOfLocalDay(start, zone, 1);
    const guard = guardAccount(api);
    let version = 0;
    async function read() {
      const current = ++version;
      try {
        const starts = await withRequestTimeout(() =>
          queue.pendingActivityStarts(lang),
        );
        if (current !== version) return;
        guard();
        const days = new Set<string>();
        for (const at of starts)
          if (at >= from && at < to) days.add(localDayOf(at, zone));
        set({ key, days });
      } catch {
        if (current === version) set({ key });
      }
    }
    const unsubscribe = queue.onActivityChanged((state) => {
      if (state === "pending") void read();
      else refresh();
    });
    // Another tab can drain the shared store while this one is hidden.
    function resume() {
      if (!document.hidden) refresh();
    }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", refresh);
    void read();
    return () => {
      version++;
      unsubscribe();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", refresh);
    };
  }, [key, lang, zone, start, refresh]);
  const loading = result?.key !== key;
  return {
    loading,
    days: loading ? undefined : result.days,
    unavailable: !loading && !result.days,
  };
}
