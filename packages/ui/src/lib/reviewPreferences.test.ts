import { expect, it, vi } from "vitest";
import {
  episodeSet,
  reviewPreferences,
  saveReviewPreferences,
} from "./reviewPreferences";
import type { WatchReviewItem } from "./watchReview";

it("shares the chosen size and direction only with this learner and language", () => {
  const values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  try {
    saveReviewPreferences("a", "ja", { mode: "production" });
    saveReviewPreferences("a", "ja", { size: 45 });
    expect(reviewPreferences("a", "ja")).toEqual({
      mode: "production",
      size: 45,
    });
    expect(reviewPreferences("b", "ja").size).toBeUndefined();
    expect(reviewPreferences("a", "es").mode).toBe("comprehension");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("fills a large set across pages without replaying an offline grade", async () => {
  const batch = await episodeSet(
    async ({ limit, after }) => {
      expect(limit).toBeLessThanOrEqual(24);
      const start = Number(after ?? 0);
      return {
        episodes: [],
        items: Array.from(
          { length: limit },
          (_, n) => ({ id: String(start + n) }) as WatchReviewItem,
        ),
        next: String(start + limit),
      };
    },
    { lang: "ja", all: false, episode: "first", limit: 50 },
    new Set(["2"]),
  );
  expect(batch.items).toHaveLength(50);
  expect(batch.items.map((row) => row.id)).not.toContain("2");
  expect(batch.next).toBe("51");
});
