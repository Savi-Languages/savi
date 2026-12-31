import { useEffect, useMemo, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";
import { scheduled, sourceKey } from "../lib/studyProgress";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";

export type SavedStatus = "Known" | "Learning" | "Saved";

// The review shelf applies a Known decision to the exact word across
// occurrences. An admission, by contrast, belongs to a specific source.
const word = (item: WatchReviewItem) =>
  JSON.stringify([item.lang, item.focus.trim()]);

type Decision = { word: string; source: string; status: SavedStatus };
type Evidence = Map<string, Decision>;

function decisions(rows: readonly WatchReviewItem[]) {
  const result: Evidence = new Map();
  for (const row of rows) {
    let status: SavedStatus = "Saved";
    if (row.learningKind !== "listening") {
      if (row.feedback === "already_known" && row.focus.trim())
        status = "Known";
      else if (scheduled(row)) status = "Learning";
    }
    result.set(row.id, { word: word(row), source: sourceKey(row), status });
  }
  return result;
}

function confirm(saved: Evidence, review: WatchReviewItem[]) {
  const current = decisions(review);
  // Review omits covered schedules. Honor explicit Known on a bookmark
  // absent from that response without reintroducing its old schedule.
  for (const [id, row] of saved) {
    if (row.status === "Known" && !current.has(id)) current.set(id, row);
  }
  return { saved, current };
}

function reconcile(saved: Evidence, snapshot: ReturnType<typeof confirm>) {
  // Removing a bookmark leaves the word's review decision intact. Reuse
  // confirmed decisions across refresh failures, replacing any that were
  // explicitly changed on a still-visible occurrence (including undo).
  if (snapshot.saved === saved) return snapshot;
  let next: typeof snapshot | undefined;
  for (const [id, row] of saved) {
    const before = snapshot.saved.get(id);
    if (before?.source !== row.source || before.status !== row.status) {
      next ??= {
        saved: new Map(snapshot.saved),
        current: new Map(snapshot.current),
      };
      next.current.set(id, row);
      next.saved.set(id, row);
    }
  }
  return next ?? snapshot;
}

function index(active: Evidence) {
  const known = new Set<string>();
  const learning = new Set<string>();
  for (const row of active.values()) {
    if (row.status === "Known") known.add(row.word);
    else if (row.status === "Learning") learning.add(row.source);
  }
  return (row: WatchReviewItem): SavedStatus => {
    if (known.has(word(row))) return "Known";
    return learning.has(sourceKey(row)) ? "Learning" : "Saved";
  };
}

export function savedStatusIndex(items: readonly WatchReviewItem[]) {
  return index(decisions(items));
}

export function useSavedStudyStatus(items?: WatchReviewItem[]) {
  const saved = useMemo(() => decisions(items ?? []), [items]);
  const [snapshot, update] = useState(() => ({ saved, current: saved }));
  useEffect(() => {
    update((previous) => reconcile(saved, previous));
    if (!saved.size) return;
    const check = guardAccount(api);
    const request = new AbortController();
    // Only the Saved endpoint supplies bookmarks and removable IDs.
    void watchReviewRequest<{ items: WatchReviewItem[] }>(
      "",
      "GET",
      undefined,
      request.signal,
    )
      .then(({ items: review }) => {
        check();
        if (!request.signal.aborted && Array.isArray(review))
          update(confirm(saved, review));
      })
      .catch(() => {
        // Keep confirmed decisions and local feedback available offline.
      });
    return () => request.abort();
  }, [saved]);
  return useMemo(
    () => index(reconcile(saved, snapshot).current),
    [saved, snapshot],
  );
}
