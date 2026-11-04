import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  episodes: vi.fn(),
  library: vi.fn(),
  sidecar: vi.fn(),
  audio: vi.fn(),
}));
vi.mock("./instances", () => ({
  api: {},
  daemonApi: { hasBaseUrl: true, getEpisodes: mocks.episodes },
}));
vi.mock("./immersion", () => ({ immersionLibrary: mocks.library }));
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
  expect(mocks.library).not.toHaveBeenCalled();
});
