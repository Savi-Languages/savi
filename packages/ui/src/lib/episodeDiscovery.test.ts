import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  account: { token: "dev:first", baseUrl: "https://unit.test" },
  sidecar: vi.fn(),
  fetch: vi.fn(),
  drive: vi.fn(),
  request: vi.fn(),
}));
vi.mock("./instances", () => ({
  api: mocks.account,
  daemonApi: { baseUrl: "http://local", token: "test", fetchRaw: mocks.fetch },
  drive: { getMedia: mocks.drive },
}));
vi.mock("./audioSource", () => ({ resolveSidecar: mocks.sidecar }));
vi.mock("./watchReview", () => ({ watchReviewRequest: mocks.request }));
import { discoverEpisode } from "./episodeDiscovery";
import type { LibraryEpisode } from "./driveLibrary";
const ep: LibraryEpisode = {
  id: "Show/Ep1",
  captureId: "netflix_1",
  source: "daemon",
  title: "Ep1",
  lang: "ja",
  lineCount: 1,
  durationMs: 1000,
  takeCount: 1,
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.account.token = "dev:first";
  mocks.request.mockResolvedValue({ added: 0 });
});
it(
  "sends the complete track but only " + "actual recorded cue positions",
  async () => {
    mocks.sidecar.mockResolvedValue({
      lines: [
        { sourceStartMs: 3000, text: "recorded" },
        { sourceStartMs: 3000 },
        { startMs: 9000, text: "legacy with no source" },
      ],
    });
    mocks.fetch.mockResolvedValue(
      new Response("FULL TRACK including unrecorded scenes"),
    );
    await discoverEpisode(ep, []);
    expect(mocks.request).toHaveBeenCalledWith(
      "/discover",
      "POST",
      expect.objectContaining({
        episodeId: "netflix_1",
        subtitles: "FULL TRACK including unrecorded scenes",
        watchedStartsMs: [3000],
      }),
    );
    expect(mocks.fetch.mock.calls[0][0]).toContain("Show%2FEp1/subtitles");
  },
);
it(
  "never substitutes a condensed " + "sidecar for a missing full track",
  async () => {
    mocks.sidecar.mockResolvedValue({
      lines: [{ sourceStartMs: 3000, text: "recorded" }],
    });
    mocks.fetch.mockResolvedValue(new Response("", { status: 404 }));
    await expect(discoverEpisode(ep, [])).rejects.toThrow(
      "Full episode subtitles are unavailable",
    );
    expect(mocks.request).not.toHaveBeenCalled();
  },
);
it("does not upload subtitles with no recorded source timing", async () => {
  mocks.sidecar.mockResolvedValue({ lines: [{ startMs: 0, text: "legacy" }] });
  await expect(discoverEpisode(ep, [])).rejects.toThrow(
    "no recorded subtitle positions",
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.request).not.toHaveBeenCalled();
});

it(
  "stops before sending a transcript if " +
    "the account changed during loading",
  async () => {
    mocks.sidecar.mockResolvedValue({ lines: [{ sourceStartMs: 3000 }] });
    mocks.fetch.mockImplementation(async () => {
      mocks.account.token = "dev:second";
      return new Response("A private transcript");
    });
    await expect(discoverEpisode(ep, [])).rejects.toThrow("Account changed");
    expect(mocks.request).not.toHaveBeenCalled();
  },
);
