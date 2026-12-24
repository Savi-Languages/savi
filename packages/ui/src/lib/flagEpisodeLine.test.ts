import { afterEach, expect, it, vi } from "vitest";
import { flagEpisodeLine } from "./flagEpisodeLine";
import { queue } from "./instances";
import { studyEpisode } from "./episodeStudy";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";
const auth = vi.hoisted(() => ({ token: "dev:alice" }));
vi.mock("./instances", () => ({ api: auth, queue: { enqueue: vi.fn() } }));
vi.mock("./episodeStudy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./episodeStudy")>()),
  studyEpisode: vi.fn(),
}));
afterEach(() => {
  vi.clearAllMocks();
  auth.token = "dev:alice";
});
const sidecar = { lang: "ja", lines: [] } as unknown as Sidecar;
it("keeps local cue flags on the daemon route", async () => {
  await flagEpisodeLine(
    { id: "ep", source: "daemon" } as LibraryEpisode,
    sidecar,
    302,
  );
  expect(queue.enqueue).toHaveBeenCalledWith("flag", {
    episodeId: "ep",
    lineId: 302,
  });
  expect(studyEpisode).not.toHaveBeenCalled();
});
it("durably flags synced cue lemmas without a daemon", async () => {
  vi.mocked(studyEpisode).mockResolvedValue({
    annotated: { lines: [{ index: 302, flagLemmas: ["猫"] }] },
  } as never);
  await flagEpisodeLine(
    { id: "ep", lang: "ja", source: "drive" } as LibraryEpisode,
    sidecar,
    302,
  );
  expect(queue.enqueue).toHaveBeenCalledWith("flaggedWords", {
    account: "alice",
    actions: [expect.objectContaining({ lemma: "猫" })],
  });
});
it("does not flag analyzed words under a switched account", async () => {
  vi.mocked(studyEpisode).mockImplementation(async () => {
    auth.token = "dev:bob";
    return {
      annotated: { lines: [{ index: 302, flagLemmas: ["猫"] }] },
    } as never;
  });
  await expect(
    flagEpisodeLine(
      { id: "ep", source: "drive" } as LibraryEpisode,
      sidecar,
      302,
    ),
  ).rejects.toThrow("Account changed");
  expect(queue.enqueue).not.toHaveBeenCalled();
});

it("uses already analyzed lemmas to queue an offline native flag", async () => {
  await flagEpisodeLine(
    { id: "ep", lang: "ja", source: "drive" } as LibraryEpisode,
    sidecar,
    302,
    { owner: "alice", lemmas: ["猫"] },
  );
  expect(studyEpisode).not.toHaveBeenCalled();
  expect(queue.enqueue).toHaveBeenCalledWith("flaggedWords", {
    account: "alice",
    actions: [expect.objectContaining({ lemma: "猫" })],
  });
});

it(
  "does not report a successful flag " + "when the line has no review words",
  async () => {
    await expect(
      flagEpisodeLine(
        { id: "ep", lang: "ja", source: "drive" } as LibraryEpisode,
        sidecar,
        302,
        { owner: "alice", lemmas: [] },
      ),
    ).rejects.toThrow("No words");
    expect(queue.enqueue).not.toHaveBeenCalled();
  },
);
