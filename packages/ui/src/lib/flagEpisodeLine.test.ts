import { afterEach, expect, it, vi } from "vitest";
import { flagEpisodeLine } from "./flagEpisodeLine";
import { ApiError } from "./api";
import { saveReadingTarget } from "./readingStudy";
import { queue } from "./instances";
import { studyEpisode } from "./episodeStudy";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";
const auth = vi.hoisted(() => ({ token: "dev:alice" }));
vi.mock("./instances", () => ({ api: auth, queue: { enqueue: vi.fn() } }));
vi.mock("./readingStudy", async (original) => ({
  ...(await original<typeof import("./readingStudy")>()),
  saveReadingTarget: vi.fn(),
}));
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
it("flags transcript words in the selected track language", async () => {
  await flagEpisodeLine(
    { id: "ep", lang: "es", source: "drive" } as LibraryEpisode,
    sidecar,
    302,
    { owner: "alice", lemmas: ["猫"] },
  );
  expect(queue.enqueue).toHaveBeenCalledWith("flaggedWords", {
    account: "alice",
    actions: [expect.objectContaining({ lang: "ja", lemma: "猫" })],
  });
});
it("uses a bookmark for analysis from a different track", async () => {
  const line = {
    index: 302,
    text: "猫",
    sourceStartMs: 3000,
    startMs: 0,
    endMs: 1000,
  };
  vi.mocked(studyEpisode).mockResolvedValueOnce({
    annotated: { lang: "es", lines: [{ index: 302, flagLemmas: ["gato"] }] },
  } as never);
  const result = await flagEpisodeLine(
    { id: "ep", title: "Cat", lang: "es", source: "drive" } as LibraryEpisode,
    { lang: "ja", lines: [line] } as Sidecar,
    302,
  );
  expect(result).toBe("bookmark");
  expect(queue.enqueue).not.toHaveBeenCalled();
  expect(saveReadingTarget).toHaveBeenCalledWith(
    expect.objectContaining({ lang: "ja", lineText: "猫" }),
    false,
  );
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
    ).rejects.toThrow("no text");
    expect(queue.enqueue).not.toHaveBeenCalled();
  },
);

it.each([404, 405, 503])(
  "saves a playable bookmark with the original " +
    "timestamp when episode " +
    "analysis is unavailable (%i)",
  async (status) => {
    const line = {
      index: 302,
      text: "手配します",
      sourceStartMs: 19000,
      startMs: 1200,
      endMs: 2700,
    };
    const transcript = {
      lang: "ja",
      lines: [{ ...line, index: 300, text: "それなら" }, line],
    } as Sidecar;
    vi.mocked(studyEpisode).mockRejectedValue(
      new ApiError(status, "", "/v2/study/episode"),
    );
    const episode = {
      id: "Violet/E07",
      title: "Episode 7",
      lang: status === 404 ? "es" : "ja",
      source: "drive",
    } as LibraryEpisode;
    await flagEpisodeLine(episode, transcript, 302);
    expect(saveReadingTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        episodeId: episode.id,
        lang: "ja",
        lineText: line.text,
        focus: "",
        textTiming: "timed",
        lineStartMs: 19000,
        lineEndMs: 20500,
        context: ["それなら"],
        kind: "bookmark",
      }),
      false,
    );
    expect(queue.enqueue).not.toHaveBeenCalled();
    vi.mocked(saveReadingTarget).mockRejectedValueOnce(Error("Offline"));
    await expect(
      flagEpisodeLine(episode, transcript, 302, undefined, true),
    ).rejects.toThrow("Offline");
  },
);
