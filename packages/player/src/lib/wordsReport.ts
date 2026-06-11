// Display ordering for words-report sections, kept pure for tests.

import type { LemmaSummary } from "./types";

/**
 * Section order: graduation candidates pinned first (closest to Known —
 * cheapest win), then most recently heard; lemma is the deterministic
 * tiebreaker. The `new` bucket never has candidates, so for it this is a
 * plain recency sort. Returns a new array; the input is not mutated.
 */
export function orderLemmas(entries: readonly LemmaSummary[]): LemmaSummary[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.graduationCandidate) - Number(a.graduationCandidate) ||
      b.lastSeenMs - a.lastSeenMs ||
      (a.lemma < b.lemma ? -1 : a.lemma > b.lemma ? 1 : 0),
  );
}
