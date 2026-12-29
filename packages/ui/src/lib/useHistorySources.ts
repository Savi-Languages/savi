import { useEffect, useMemo, useState } from "react";
import { guardAccount } from "./accountSubject";
import { api } from "./instances";
import { subscribeKnowledge } from "./knowledgeChanges";
import { historyLine } from "./wordHistory";
import type { WatchReviewItem } from "./watchReview";

type View = "list" | "selected" | "details";

// Treat unknown sources as unavailable until their original line matches.
// A new selection, view or account must never reuse an older result.
export function useHistorySources(
  items: WatchReviewItem[],
  view: View = "list",
) {
  const [owner] = useState(() => guardAccount(api));
  const [result, setResult] = useState<{
    items: WatchReviewItem[];
    view: View;
    valid: Set<WatchReviewItem>;
  }>();
  useEffect(() => {
    if (!items.length) return;
    let version = 0;
    const check = () => {
      const id = ++version;
      setResult(undefined);
      if (document.hidden) return;
      const valid = new Set<WatchReviewItem>();
      // Check a few lines at a time without opening cloud books for a list.
      async function load() {
        for (let n = 0; n < items.length; n += 4) {
          if (version !== id) return;
          owner();
          const batch = items.slice(n, n + 4);
          const matches = await Promise.all(
            batch.map((item) =>
              historyLine(item, view !== "list").catch(() => false),
            ),
          );
          if (version !== id) return;
          owner();
          batch.forEach((item, index) => {
            if (matches[index]) valid.add(item);
          });
          setResult({ items, view, valid: new Set(valid) });
        }
      }
      void load().catch(() => {
        if (version === id) setResult({ items, view, valid: new Set() });
      });
    };
    check();
    const unsubscribe = subscribeKnowledge(check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      version++;
      unsubscribe();
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [items, owner, view]);
  if (result && result.items === items && result.view === view)
    return result.valid;
}

export function useHistorySource(item?: WatchReviewItem, details = false) {
  const items = useMemo(() => (item ? [item] : []), [item]);
  const valid = useHistorySources(items, details ? "details" : "selected");
  return item && valid?.has(item);
}
