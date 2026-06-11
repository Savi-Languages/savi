import { describe, expect, it } from "vitest";
import type { LemmaSummary } from "./types";
import { orderLemmas } from "./wordsReport";

function lemma(overrides: Partial<LemmaSummary> & { lemma: string }): LemmaSummary {
  return {
    exposures: 1,
    exposureDays: 1,
    lastSeenMs: 0,
    graduationCandidate: false,
    ...overrides,
  };
}

describe("orderLemmas", () => {
  it("pins graduation candidates ahead of non-candidates regardless of recency", () => {
    const out = orderLemmas([
      lemma({ lemma: "fresh", lastSeenMs: 9_000 }),
      lemma({ lemma: "grad", lastSeenMs: 1_000, graduationCandidate: true }),
    ]);
    expect(out.map((e) => e.lemma)).toEqual(["grad", "fresh"]);
  });

  it("sorts by lastSeenMs descending within the same candidacy group", () => {
    const out = orderLemmas([
      lemma({ lemma: "old", lastSeenMs: 1_000 }),
      lemma({ lemma: "newest", lastSeenMs: 3_000 }),
      lemma({ lemma: "mid", lastSeenMs: 2_000 }),
    ]);
    expect(out.map((e) => e.lemma)).toEqual(["newest", "mid", "old"]);
  });

  it("orders candidates among themselves by recency too", () => {
    const out = orderLemmas([
      lemma({ lemma: "g-old", lastSeenMs: 1_000, graduationCandidate: true }),
      lemma({ lemma: "plain", lastSeenMs: 5_000 }),
      lemma({ lemma: "g-new", lastSeenMs: 2_000, graduationCandidate: true }),
    ]);
    expect(out.map((e) => e.lemma)).toEqual(["g-new", "g-old", "plain"]);
  });

  it("breaks full ties deterministically by lemma", () => {
    const out = orderLemmas([
      lemma({ lemma: "b", lastSeenMs: 1_000 }),
      lemma({ lemma: "a", lastSeenMs: 1_000 }),
      lemma({ lemma: "c", lastSeenMs: 1_000 }),
    ]);
    expect(out.map((e) => e.lemma)).toEqual(["a", "b", "c"]);
  });

  it("returns a new array without mutating the input", () => {
    const input = [
      lemma({ lemma: "z", lastSeenMs: 1 }),
      lemma({ lemma: "a", lastSeenMs: 2, graduationCandidate: true }),
    ];
    const snapshot = input.map((e) => e.lemma);
    const out = orderLemmas(input);
    expect(out).not.toBe(input);
    expect(input.map((e) => e.lemma)).toEqual(snapshot);
  });

  it("handles an empty section", () => {
    expect(orderLemmas([])).toEqual([]);
  });
});
