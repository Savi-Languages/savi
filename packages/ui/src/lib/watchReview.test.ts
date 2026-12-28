import { afterEach, describe, it, expect, vi } from "vitest";
import {
  locateReviewAudio,
  canRateListening,
  reviewAudio,
  dueWatchItems,
  type WatchReviewItem,
} from "./watchReview";
import type { Sidecar } from "./types";
import { resolveSidecar } from "./audioSource";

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
const daemon = vi.hoisted(() => ({ hasBaseUrl: true, getEpisodes: episodes }));
const driveFiles = vi.hoisted(() =>
  vi.fn(async () =>
    ["audio", "sidecar"].map((saviType) => ({
      id: saviType,
      name: saviType,
      appProperties: { saviType, saviCaptureId: "episode" },
    })),
  ),
);
vi.mock("./instances", () => ({
  api: { baseUrl: "http://cloud", token: "dev:review" },
  daemonApi: daemon,
  drive: { listReviewEpisodeFiles: driveFiles },
}));
vi.mock("./audioSyncSettings", () => ({
  getAudioSync: () => ({ enabled: true }),
}));
vi.mock("./audioSource", () => ({
  resolveSidecar: vi.fn(async () => ({
    lines: [{ sourceStartMs: 0, startMs: 100, endMs: 1800 }],
  })),
  resolveAudioUrl: async () => ({ url: "fixture" }),
}));

describe("watching review", () => {
  afterEach(() => {
    daemon.hasBaseUrl = true;
    vi.clearAllMocks();
  });

  it("plays a legacy cue that starts at zero", async () => {
    const cue = { episodeId: "episode", lineStartMs: 0, lineEndMs: 1700 };
    expect(await reviewAudio(cue as WatchReviewItem)).toEqual({
      url: "fixture",
      startMs: 100,
      endMs: 1800,
    });
    expect(episodes).toHaveBeenCalledTimes(1);
    expect(resolveSidecar).toHaveBeenCalledWith({
      id: "episode",
      source: "daemon",
    });
    expect(driveFiles).not.toHaveBeenCalled();
  });

  it("finds a zero cue in Drive on hosts without a daemon", async () => {
    daemon.hasBaseUrl = false;
    const cue = { episodeId: "episode", lineStartMs: 0, lineEndMs: 1700 };
    expect(await reviewAudio(cue as WatchReviewItem)).toEqual({
      url: "fixture",
      startMs: 100,
      endMs: 1800,
    });
    expect(episodes).not.toHaveBeenCalled();
    expect(driveFiles).toHaveBeenCalledTimes(1);
    expect(driveFiles).toHaveBeenCalledWith("episode");
    expect(resolveSidecar).toHaveBeenCalledWith(
      expect.objectContaining({ id: "episode", source: "drive" }),
    );
  });

  it("never looks up the zero cue for untimed text", async () => {
    const cue = {
      episodeId: "episode",
      lineStartMs: 0,
      lineEndMs: 0,
      textTiming: "untimed",
    } as WatchReviewItem;
    expect(await reviewAudio(cue)).toBeNull();
    expect(driveFiles).not.toHaveBeenCalled();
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
            { ...base, id: "known", feedback: "already_known" },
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

it(
  "only admitted due items are ready, " + "including hover and bookmark kinds",
  async () => {
    const { isWatchReviewReady } = await import("./watchReview");
    const base = {
      state: "candidate",
      kind: "hover",
      dueAtMs: 0,
      dismissed: false,
    } as import("./watchReview").WatchReviewItem;
    expect(isWatchReviewReady(base, 100)).toBe(false);
    expect(
      isWatchReviewReady({ ...base, state: "bookmark", kind: "bookmark" }, 100),
    ).toBe(false);
    expect(isWatchReviewReady({ ...base, state: "scheduled" }, 100)).toBe(true);
    expect(
      isWatchReviewReady({ ...base, state: "scheduled", dueAtMs: 200 }, 100),
    ).toBe(false);
  },
);
