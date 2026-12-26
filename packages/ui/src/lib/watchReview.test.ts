import { describe, it, expect, vi } from "vitest";
import {
  locateReviewAudio,
  canRateListening,
  reviewAudio,
  dueWatchItems,
  type WatchReviewItem,
} from "./watchReview";
import type { Sidecar } from "./types";

const episodes = vi.hoisted(() =>
  vi.fn(async () => ({ episodes: [{ id: "episode" }] })),
);
const { openBook, loadReadingAudio } = vi.hoisted(() => ({
  openBook: vi.fn(),
  loadReadingAudio: vi.fn(),
}));
vi.mock("./readingRepository", () => ({
  ReadingRepository: class {
    open = openBook;
  },
}));
vi.mock("./readingAudio", () => ({ loadReadingAudio }));
vi.mock("./instances", () => ({ daemonApi: { getEpisodes: episodes } }));
vi.mock("./audioSource", () => ({
  resolveSidecar: async () => ({
    lines: [{ sourceStartMs: 0, startMs: 100, endMs: 1800 }],
  }),
  resolveAudioUrl: async () => ({ url: "fixture" }),
}));

describe("watching review", () => {
  it("plays a legacy cue that starts at zero", async () => {
    const cue = { episodeId: "episode", lineStartMs: 0, lineEndMs: 1700 };
    expect(await reviewAudio(cue as WatchReviewItem)).toEqual({
      url: "fixture",
      startMs: 100,
      endMs: 1800,
    });
  });

  it("never looks up the zero cue for untimed text", async () => {
    episodes.mockClear();
    const cue = {
      episodeId: "episode",
      lineStartMs: 0,
      lineEndMs: 0,
      textTiming: "untimed",
    } as WatchReviewItem;
    expect(await reviewAudio(cue)).toBeNull();
    expect(episodes).not.toHaveBeenCalled();
  });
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

it("requires actual playback before rating a timed reading as heard", () => {
  const cue = { id: "a", episodeId: "reading:book:7" } as WatchReviewItem;
  expect(canRateListening(cue, null)).toBe(false);
  expect(canRateListening(cue, "other")).toBe(false);
  expect(canRateListening(cue, "a")).toBe(true);
  expect(canRateListening({ ...cue, textTiming: "untimed" }, "a")).toBe(false);
  expect(canRateListening({ ...cue, episodeId: "episode" }, null)).toBe(true);
});

it("replays only the matching Reading passage from local audio", async () => {
  const document = {
    sentences: [{ text: "fixture.", startMs: 1200, endMs: 1650 }],
  };
  const id = "11111111-1111-4111-8111-111111111111";
  openBook.mockResolvedValue({ record: { document } });
  loadReadingAudio
    .mockResolvedValueOnce(new Blob(["synthetic audio"]))
    .mockResolvedValueOnce(undefined);
  const cue = {
    episodeId: `reading:${id}:0`,
    lineText: "fixture.",
    textTiming: "timed",
  } as WatchReviewItem;
  const clip = await reviewAudio(cue);
  try {
    expect(openBook).toHaveBeenCalledWith(id);
    expect(clip).toMatchObject({
      url: expect.stringMatching(/^blob:/),
      startMs: 1200,
      endMs: 1650,
    });
    await expect(reviewAudio(cue)).resolves.toBeNull();
    await expect(
      reviewAudio({ ...cue, lineText: "changed." }),
    ).resolves.toBeNull();
    expect(loadReadingAudio).toHaveBeenCalledTimes(2);
  } finally {
    clip?.revoke?.();
  }
});
