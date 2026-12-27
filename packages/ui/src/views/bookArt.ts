import type { ReadingSummary } from "../lib/reading";
export function bookArt(book: ReadingSummary) {
  const covers = ["Harbor", "Train", "Market"] as const;
  const hash = Array.from(book.id).reduce(
    (n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0,
    0,
  );
  return covers[hash % covers.length];
}
