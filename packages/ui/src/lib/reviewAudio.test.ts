import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  episodes: vi.fn(),
  files: vi.fn(),
  saved: vi.fn(),
  sidecar: vi.fn(),
  audio: vi.fn(),
}));
vi.mock("./instances", () => ({
  api: {},
  drive: { listReviewEpisodeFiles: mocks.files },
  daemonApi: { hasBaseUrl: true, getEpisodes: mocks.episodes },
}));
vi.mock("./episodeDownloads", () => ({
  nativeEpisodeDownloads: () => ({ list: mocks.saved }),
}));
vi.mock("./audioSyncSettings", () => ({
  getAudioSync: () => ({ enabled: true }),
}));
vi.mock("./audioSource", () => ({
  resolveSidecar: mocks.sidecar,
  resolveAudioUrl: mocks.audio,
}));
import { reviewAudio, type WatchReviewItem } from "./watchReview";
it("plays a local matching recording without waiting for Drive", async () => {
  mocks.episodes.mockResolvedValue({
    episodes: [{ id: "Antihero/Episode 2", captureId: "netflix_81766263" }],
  });
  mocks.sidecar.mockResolvedValue({
    lines: [{ sourceStartMs: 788688, startMs: 185000, endMs: 189000 }],
  });
  mocks.audio.mockResolvedValue({ url: "local-audio" });
  expect(
    await reviewAudio({
      episodeId: "netflix:81766263",
      lineStartMs: 788688,
    } as WatchReviewItem),
  ).toEqual({ url: "local-audio", startMs: 185000, endMs: 189000 });
  expect(mocks.files).not.toHaveBeenCalled();
});

it.each(["wrong language", "stale text", "ambiguous time"])(
  "skips a recording with %s before loading its audio",
  async (reason) => {
    vi.clearAllMocks();
    const cue = {
      episodeId: "synthetic",
      lang: "ja",
      lineText: "雨",
      lineStartMs: 500,
      lineEndMs: 900,
    } as WatchReviewItem;
    const line = { text: "雨", sourceStartMs: 500, startMs: 100, endMs: 500 };
    mocks.episodes.mockResolvedValue({ episodes: [{ id: cue.episodeId }] });
    mocks.saved.mockResolvedValue([]);
    mocks.files.mockResolvedValue(
      ["audio", "sidecar"].map((saviType) => ({
        id: saviType,
        appProperties: { saviCaptureId: cue.episodeId, saviType },
      })),
    );
    mocks.sidecar.mockImplementation(async ({ source }) =>
      source === "daemon"
        ? {
            lang: reason === "wrong language" ? "zh" : "ja",
            lines:
              reason === "ambiguous time"
                ? [line, line]
                : [
                    {
                      ...line,
                      text: reason === "stale text" ? "雪" : line.text,
                    },
                  ],
          }
        : {
            lang: "ja",
            lines: [{ ...line, startMs: 600, endMs: 1000 }],
          },
    );
    mocks.audio.mockResolvedValue({ url: "fixture" });
    expect(await reviewAudio(cue)).toEqual({
      url: "fixture",
      startMs: 600,
      endMs: 1000,
    });
    expect(mocks.audio).toHaveBeenCalledTimes(1);
    expect(mocks.audio).toHaveBeenCalledWith(
      expect.objectContaining({ source: "drive" }),
    );
  },
);

it(
  "requests only the selected episode " +
    "when there is no downloaded " +
    "recording",
  async () => {
    mocks.episodes.mockResolvedValue({ episodes: [] });
    mocks.saved.mockResolvedValue([]);
    const props = { saviCaptureId: "netflix_100", saviEpisodeId: "Violet/E07" };
    mocks.files.mockResolvedValue(
      ["audio", "sidecar"].map((kind) => ({
        id: kind,
        appProperties: { ...props, saviType: kind },
      })),
    );
    mocks.sidecar.mockResolvedValue({
      lines: [{ sourceStartMs: 100, startMs: 5, endMs: 55 }],
    });
    mocks.audio.mockResolvedValue({ url: "drive-audio" });
    const result = await reviewAudio({
      episodeId: "netflix:100",
      lineStartMs: 100,
    } as WatchReviewItem);
    expect(mocks.files).toHaveBeenCalledWith("netflix:100");
    expect(result).toEqual({ url: "drive-audio", startMs: 5, endMs: 55 });
  },
);
