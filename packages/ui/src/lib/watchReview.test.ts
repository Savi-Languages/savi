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
  describe("recorded subtitle replay", () => {
    const line = {
      index: 1,
      sourceStartMs: 4000,
      text: "雨 & 雪。",
      startMs: 600,
      endMs: 1200,
    };
    const ruby = "<ruby>雨<rt>あめ</rt></ruby> &amp; 雪。";
    const legacy = "雨あめ &amp; 雪。";
    const span = { startMs: 600, endMs: 1200 };
    const find = (lines: (typeof line)[], text?: string) =>
      locateReviewAudio({ lines } as Sidecar, 4000, text);

    it("rejects a changed cue at the saved time", () => {
      expect(find([line], "雪。")).toBeNull();
    });
    it("never guesses between two exact copies at the same time", () => {
      const copy = { ...line, index: 2, startMs: 1300, endMs: 1700 };
      expect(find([line, copy], line.text)).toBeNull();
      expect(find([copy, line], line.text)).toBeNull();
      expect(find([line, copy])).toBeNull();
    });
    it("matches the right occurrence of a repeated sentence", () => {
      const first = { ...line, sourceStartMs: 0, startMs: 0, endMs: 400 };
      expect(find([first, line], line.text)).toEqual(span);
      expect(find([first], line.text)).toBeNull();
    });
    it.each([line.text, legacy, ruby, "  雨   & 雪。 "])(
      "keeps a verified spelling when a second cue shares the time (%s)",
      (text) => {
        expect(
          find(
            [
              { ...line, text: "別" },
              { ...line, text },
            ],
            ruby,
          ),
        ).toEqual(span);
      },
    );
    it("rejects two possible spellings at the same time", () => {
      expect(find([line, { ...line, text: legacy }], ruby)).toBeNull();
    });
    it.each(["猫<br>行く", "{\\an8}猫行く", "猫<br/>行く"])(
      "matches the recorded spelling of %s",
      (source) => {
        expect(find([{ ...line, text: "猫行く" }], source)).toEqual(span);
      },
    );
    it("keeps spaces distinct and rejects ambiguous breaks", () => {
      const compact = { ...line, text: "猫行く" };
      const spaced = { ...line, text: "猫 行く" };
      expect(find([compact], "猫 行く")).toBeNull();
      expect(find([spaced], "猫<br>行く")).toEqual(span);
      expect(find([spaced, compact], "猫<br>行く")).toBeNull();
    });
    it("never matches empty text or an invalid source timestamp", () => {
      expect(find([line], "")).toBeNull();
      expect(find([line], " ")).toBeNull();
      const lines = [{ ...line, sourceStartMs: -2 }];
      expect(locateReviewAudio({ lines } as Sidecar, -2, line.text)).toBeNull();
    });
    it.each([
      [0, 0],
      [-1, 30],
      [200, 100],
      [0, Infinity],
      [NaN, 300],
    ])("skips invalid recording bounds from %s to %s", (startMs, endMs) => {
      expect(find([{ ...line, startMs, endMs }], line.text)).toBeNull();
    });
  });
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
