import { describe, it, expect } from "vitest";
import { coherentScene, relatedEpisodes } from "./immersion";
import { dueWatchItems, type WatchReviewItem } from "./watchReview";
describe("immersion boundaries", () => {
  it(
    "never makes candidates or bookmarks due, while retaining legacy " +
      "reviews",
    () => {
      const base = {
        lang: "ja",
        dueAtMs: 1,
        createdAtMs: 1,
        dismissed: false,
      } as WatchReviewItem;
      expect(
        dueWatchItems(
          [
            { ...base, id: "legacy" },
            { ...base, id: "candidate", state: "candidate" },
            { ...base, id: "bookmark", state: "bookmark" },
          ],
          "ja",
          10,
        ).map((i) => i.id),
      ).toEqual(["legacy"]);
    },
  );
  it("keeps adjacent dialogue but stops at a scene gap", () => {
    const lines = [
      {
        startMs: 0,
        endMs: 1000,
        sourceStartMs: 0,
        sourceEndMs: 1000,
        text: "a",
      },
      {
        startMs: 1000,
        endMs: 2000,
        sourceStartMs: 1100,
        sourceEndMs: 2100,
        text: "b",
      },
      {
        startMs: 2000,
        endMs: 3000,
        sourceStartMs: 90000,
        sourceEndMs: 91000,
        text: "c",
      },
    ];
    expect(coherentScene(lines as never, 1).map((l) => l.text)).toEqual([
      "a",
      "b",
    ]);
  });
  it("uses actual show metadata and never invents genre similarity", () => {
    const eps = [
      { id: "a", show: "Drama", lang: "ja" },
      { id: "b", show: "Drama", lang: "ja" },
      { id: "c", show: "Other", lang: "ja" },
      { id: "d", show: "Drama", lang: "en" },
    ];
    expect(
      relatedEpisodes(eps as never, eps[0] as never).map((e) => e.id),
    ).toEqual(["b"]);
  });
  it("keeps different adaptations out of the same autoplay queue", () => {
    const eps = [
      { id: "a", show: "Drama", showId: "original", lang: "ja" },
      { id: "b", show: "Drama", showId: "remake", lang: "ja" },
      { id: "c", show: "ドラマ", showId: "original", lang: "ja" },
    ];
    expect(
      relatedEpisodes(eps as never, eps[0] as never).map((e) => e.id),
    ).toEqual(["c"]);
  });
  it("never queues unconnected recordings labelled Unknown Show", () => {
    const eps = [
      { id: "a", show: "Unknown Show", lang: "ja" },
      { id: "b", show: "Unknown Show", lang: "ja" },
    ];
    expect(relatedEpisodes(eps as never, eps[0] as never)).toEqual([]);
  });
});
