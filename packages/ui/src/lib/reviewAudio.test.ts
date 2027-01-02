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
  ).toEqual({ url: "local-audio", startMs: 184650, endMs: 189200 });
  expect(mocks.files).not.toHaveBeenCalled();
});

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
    expect(result).toEqual({ url: "drive-audio", startMs: 0, endMs: 255 });
  },
);
