import type { Order } from "../BookDisplay";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readingAccountScope } from "../../lib/readingRepository";
import type { ReadingSummary } from "../../lib/reading";

function started({ progress }: ReadingSummary) {
  return (
    progress.startedAtMs !== undefined ||
    progress.sentence > 0 ||
    progress.audioMs > 0
  );
}
export function inProgress(book: ReadingSummary) {
  return !book.progress.finished && !book.progress.archived && started(book);
}
export function shelfProgress(book: ReadingSummary) {
  const { progress, sentenceCount } = book;
  const total = sentenceCount.toLocaleString();
  const length = total + (sentenceCount === 1 ? " passage" : " passages");
  if (progress.finished) return "Finished · " + length;
  if (!sentenceCount || !started(book)) return length;
  const current = Math.min(sentenceCount, Math.max(1, progress.sentence + 1));
  return `Passage ${current.toLocaleString()} of ${total}`;
}
export function useReadingLibraryState(active: boolean) {
  const scope = readingAccountScope();
  const [group, setGroup] = useState(true);
  const [order, sort] = useState<Order>("Recently opened");
  const [filter, setFilter] = useState("all");
  const [details, setDetails] = useState(false);
  const [owner, setOwner] = useState<string>();
  const [expandedShow, setExpandedShow] = useState<string>();
  const [query, setQuery] = useState("");
  const returnTarget = useRef<string | null>(null);
  useLayoutEffect(() => {
    setFilter("all");
    setExpandedShow(undefined);
    setQuery("");
    returnTarget.current = null;
    let prefs: Partial<{ group: boolean; details: boolean; order: Order }> = {};
    try {
      prefs =
        JSON.parse(localStorage.getItem("soak.shelf." + scope) || "{}") || {};
    } catch {
      // Use the default shelf when storage is blocked or invalid.
    }

    setGroup(prefs.group !== false);
    setDetails(prefs.details === true);
    sort(
      prefs.order && ["Title", "Progress", "Level"].includes(prefs.order)
        ? prefs.order
        : "Recently opened",
    );
    setOwner(scope);
  }, [scope]);
  useEffect(() => {
    if (owner !== scope) return;
    try {
      localStorage.setItem(
        "soak.shelf." + scope,
        JSON.stringify({ group, details, order }),
      );
    } catch {
      // The current shelf selection still works in memory.
    }
  }, [owner, scope, group, details, order]);
  useEffect(() => {
    if (!active) {
      returnTarget.current = null;
      setExpandedShow(undefined);
    }
  }, [active]);
  return {
    group,
    setGroup,
    order,
    sort,
    expandedShow,
    setExpandedShow,
    filter,
    setFilter,
    query,
    setQuery,
    returnTarget,
    details,
    setDetails,
  };
}
