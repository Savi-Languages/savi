import { describe, it, expect } from "vitest";
import {
  locateReviewAudio,
  dueWatchItems,
  type WatchReviewItem,
} from "./watchReview";
import type { Sidecar } from "./types";
describe("watching review", () => {
  it("maps source timestamp to recorded audio without guessing the wrong line", () => {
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
  });
  it("keeps later, dismissed and other-language items out of today's queue", () => {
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
          { ...base, id: "known", feedback: "already_known" },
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

it('only admitted due items are ready, including hover and bookmark kinds',async()=>{
  const {isWatchReviewReady}=await import('./watchReview');
  const base={state:'candidate',kind:'hover',dueAtMs:0,dismissed:false} as import('./watchReview').WatchReviewItem;
  expect(isWatchReviewReady(base,100)).toBe(false);
  expect(isWatchReviewReady({...base,state:'bookmark',kind:'bookmark'},100)).toBe(false);
  expect(isWatchReviewReady({...base,state:'scheduled'},100)).toBe(true);
  expect(isWatchReviewReady({...base,state:'scheduled',dueAtMs:200},100)).toBe(false);
});
