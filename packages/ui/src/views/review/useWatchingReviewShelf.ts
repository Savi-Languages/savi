import { episodeSet } from "../../lib/reviewPreferences";
import type { RefObject } from "react";
import { useCallback, useRef, useState } from "react";
import { guardAccount } from "../../lib/accountSubject";
import { api, queue } from "../../lib/instances";
import {
  legacyShelfPage,
  reviewShelfUrl,
  type ShelfPage,
  type ShelfQuery,
} from "../../lib/reviewEpisodeShelf";
import {
  watchReviewRequest,
  type WatchReviewItem,
} from "../../lib/watchReview";
/** Let an index batch finish before polling, and pause while the app sleeps. */
function waitForReviewRetry(signal: AbortSignal, delay: number) {
  return new Promise<void>((resolve, reject) => {
    let timer: number | undefined;
    let elapsed = delay === 0;
    function finish() {
      const visible = document.visibilityState !== "hidden";
      if (!signal.aborted && (!elapsed || !visible)) return;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", finish);
      signal.removeEventListener("abort", finish);
      if (signal.aborted) reject(new DOMException("Cancelled", "AbortError"));
      else resolve();
    }
    if (delay) {
      timer = window.setTimeout(() => {
        elapsed = true;
        finish();
      }, delay);
    }
    document.addEventListener("visibilitychange", finish);
    signal.addEventListener("abort", finish);
    finish();
  });
}

export function useWatchingReviewShelf(
  downloadForSession: boolean,
  alive: RefObject<boolean>,
  setError: (value: string) => void,
) {
  const [revision, refreshShelf] = useState(0);
  const legacyItems = useRef<WatchReviewItem[] | null>(null);
  const legacyLoad = useRef<Promise<void> | null>(null);
  const pageLifetime = useRef(new AbortController());
  const fetchBatch = useCallback(
    async (
      query: ShelfQuery,
      signal = pageLifetime.current.signal,
      onPreparing?: () => void,
    ) => {
      if (downloadForSession && !legacyItems.current) await openLegacy();
      else if (legacyLoad.current) await legacyLoad.current;
      if (legacyItems.current)
        return legacyShelfPage(legacyItems.current, query, Date.now());
      const path = reviewShelfUrl(query);
      let delay = 0;
      for (;;) {
        if (delay || document.visibilityState === "hidden")
          await waitForReviewRetry(signal, delay);
        if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
        const batch = await watchReviewRequest<ShelfPage>(
          path,
          "GET",
          undefined,
          signal,
        );
        if (!batch.preparing) return batch;
        if (!delay) onPreparing?.();
        delay = Math.min(2000, delay ? delay * 2 : 350);
      }
    },
    [downloadForSession],
  );
  const fetchPage = useCallback(
    async (
      query: ShelfQuery,
      signal?: AbortSignal,
      onPreparing?: () => void,
    ) => {
      if (!query.episode || query.ids)
        return fetchBatch(query, signal, onPreparing);
      const pending = await queue.pendingEpisodeGrades();
      return episodeSet(
        (part) => fetchBatch(part, signal, onPreparing),
        query,
        pending,
      );
    },
    [fetchBatch],
  );
  function refreshAfterAdding() {
    if (legacyItems.current)
      void openLegacy()
        .then(() => refreshShelf((n) => n + 1))
        .catch(() => {
          if (alive.current)
            setError("Words saved. Refresh your episodes to see them.");
        });
    else refreshShelf((n) => n + 1);
  }
  function openLegacy() {
    if (legacyLoad.current) return legacyLoad.current;
    const signal = pageLifetime.current.signal;
    const checkAccount = guardAccount(api);
    legacyLoad.current = watchReviewRequest<{
      items: WatchReviewItem[];
    }>("", "GET", undefined, signal)
      .then((loaded) => {
        if (signal.aborted) return;
        checkAccount();
        legacyItems.current = loaded.items;
      })
      .finally(() => {
        legacyLoad.current = null;
      });
    return legacyLoad.current;
  }
  return {
    revision,
    legacyItems,
    pageLifetime,
    fetchPage,
    refreshAfterAdding,
    openLegacy,
  };
}
