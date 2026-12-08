import { describe, it, expect } from "vitest";
import {
  locateReviewAudio,
  dueWatchItems,
  type WatchReviewItem,
} from "./watchReview";
import type { Sidecar } from "./types";
describe("watching review", () => {
  it(
    "maps source timestamp to recorded audio without guessing the wrong " +
      "line",
    () => {
      const sidecar = {
        lines: [
          {
            index: 7,
            text: "test",
            startMs: 200,
            endMs: 3000,
            sourceStartMs: 240000,
          },
        ],
      } as Sidecar;
      expect(locateReviewAudio(sidecar, 240000)).toEqual({
        startMs: 200,
        endMs: 3000,
      });
      expect(locateReviewAudio(sidecar, 200)).toBeNull();
    },
  );
  it(
    "uses the bookmarked text when two " + "subtitle lines share a timestamp",
    () => {
      const sidecar = {
        lines: [
          { text: "甲", sourceStartMs: 500, startMs: 100, endMs: 250 },
          { text: "乙", sourceStartMs: 500, startMs: 250, endMs: 500 },
        ],
      } as Sidecar;
      expect(locateReviewAudio(sidecar, 500, "乙")).toEqual({
        startMs: 250,
        endMs: 500,
      });
      expect(locateReviewAudio(sidecar, 500, "丙")).toBeNull();
    },
  );
  it(
    "keeps later, " + "dismissed and other-language items out of today's queue",
    () => {
      const base = {
        id: "a",
        lang: "ja",
        dueAtMs: 0,
        createdAtMs: 0,
        dismissed: false,
      } as WatchReviewItem;
      expect(
        dueWatchItems(
          [
            base,
            { ...base, id: "b", dismissed: true },
            { ...base, id: "c", dueAtMs: 200 },
            { ...base, id: "d", lang: "es" },
          ],
          "ja",
          100,
        ).map((i) => i.id),
      ).toEqual(["a"]);
    },
  );
});
