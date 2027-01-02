import { useLayoutEffect, useRef } from "react";

// Local recordings and the saved review index can finish in either order.
// Append newly discovered titles so a cover never moves under a tap.
export function useReviewShowOrder(
  names: string[],
  queryKey: string,
  inShow: boolean,
) {
  const previous = useRef<{ key: string; titles: string[] } | null>(null);
  const saved = previous.current;
  const incoming = new Set(names);
  const kept =
    saved?.key === queryKey && !inShow
      ? saved.titles.filter((name) => incoming.delete(name))
      : [];
  const ordered = [...kept, ...incoming];
  useLayoutEffect(() => {
    if (!inShow && ordered.length) {
      previous.current = { key: queryKey, titles: ordered };
    }
  }, [ordered, queryKey, inShow]);
  return ordered;
}
