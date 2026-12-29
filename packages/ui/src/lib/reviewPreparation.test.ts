import { mocks, episode, sidecar } from "./reviewPreparation.testFixtures";
import { expect, it } from "vitest";
import {
  prepareEpisodeVocabulary,
  drainVocabularyRetirements,
} from "./reviewPreparation";
import type { Sidecar } from "./types";

it(
  "does not transmit " +
    "transcript text " +
    "without the background " +
    "preference",
  async () => {
    mocks.settings.mockResolvedValue({ settings: {} });
    await prepareEpisodeVocabulary(episode, sidecar);
    expect(mocks.request).not.toHaveBeenCalled();
  },
);
it(
  "prepares source timings without " +
    "claiming a hover or admitting " +
    "practice",
  async () => {
    mocks.settings.mockResolvedValue({
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    });
    await prepareEpisodeVocabulary(episode, sidecar);
    const [path, method, body] = mocks.request.mock.calls[0];
    expect(path).toBe("/prepare");
    expect(method).toBe("POST");
    expect(body.lines[0]).toMatchObject({
      lineText: "食べました",
      lineStartMs: 5000,
      lineEndMs: 5800,
      dwellMs: 0,
    });
  },
);

it("requires a receipt before allowing local reclamation", async () => {
  mocks.settings.mockResolvedValue({
    settings: {
      saviBackgroundReview: { value: true },
      transcriptSync: { value: { enabled: true } },
    },
  });
  mocks.request.mockResolvedValue({});
  await expect(prepareEpisodeVocabulary(episode, sidecar)).rejects.toThrow(
    "not acknowledged",
  );
});
it("allows cleanup when the user has disabled preparation", async () => {
  mocks.settings.mockResolvedValue({ settings: {} });
  expect(await prepareEpisodeVocabulary(episode, sidecar)).toBe(true);
});

it(
  "requires the complete snapshot " +
    "acknowledgment before reclaiming " +
    "media",
  async () => {
    mocks.settings.mockResolvedValue({
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    });
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/prepare")
        return { analysisIds: ["id"], status: "staged", contentVersioning: 1 };
      throw Error("Source conflict");
    });
    await expect(prepareEpisodeVocabulary(episode, sidecar)).rejects.toThrow(
      "Source conflict",
    );
    expect(mocks.request.mock.calls[1][0]).toBe("/content");
    expect(mocks.request.mock.calls[1][2].analysisIds).toEqual(["id"]);
  },
);

it(
  "fences " +
    "explicit " +
    "source deletion " +
    "before allowing media " +
    "deletion",
  async () => {
    const { retireEpisodeVocabulary } = await import("./reviewPreparation");
    mocks.settings.mockResolvedValue({
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    });
    mocks.request.mockImplementation(
      async (path: string, _method: string, body: Record<string, unknown>) =>
        path.startsWith("/content?")
          ? { revision: 7 }
          : { sourceId: body.sourceId, revision: 8, deleted: true },
    );
    await retireEpisodeVocabulary(episode);
    await drainVocabularyRetirements();
    expect(mocks.request.mock.calls[1][2]).toMatchObject({
      expectedRevision: 7,
      analysisIds: [],
      deleted: true,
    });
    mocks.request.mockRejectedValueOnce(Error("offline"));
    await expect(retireEpisodeVocabulary(episode)).resolves.toBeUndefined();
  },
);

it(
  "keeps raw neighboring context consistent with native preparation and " +
    "rejects malformed cues",
  async () => {
    const { preparationLines } = await import("./reviewPreparation");
    const data = {
      lines: [
        { text: "前", sourceStartMs: 0, startMs: 0, endMs: 100 },
        { text: "時刻なし", startMs: 100, endMs: 200 },
        { text: "食べない", sourceStartMs: 900, startMs: 200, endMs: 400 },
        { text: "長い", sourceStartMs: 1000, startMs: 0, endMs: 130000 },
      ],
    } as Sidecar;
    const lines = preparationLines(episode, data);
    expect(lines).toHaveLength(2);
    expect(lines[1].context).toEqual(["前", "時刻なし"]);
    expect(lines[1].lineEndMs).toBe(1100);
  },
);

it(
  "never replaces a " +
    "complete manifest " +
    "with an empty or partial " +
    "transcript",
  async () => {
    mocks.settings.mockResolvedValue({
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    });
    for (const lines of [
      [],
      [...sidecar.lines, { text: "missing timing", startMs: 0, endMs: 100 }],
    ]) {
      await expect(
        prepareEpisodeVocabulary(episode, { ...sidecar, lines } as Sidecar),
      ).rejects.toThrow("incomplete source timing");
    }
    expect(mocks.request).not.toHaveBeenCalled();
  },
);

it(
  "retires an existing managed source even after background processing is " +
    "disabled",
  async () => {
    const { retireEpisodeVocabulary } = await import("./reviewPreparation");
    mocks.settings.mockResolvedValue({ settings: {} });
    mocks.request.mockImplementation(
      async (path: string, _method: string, body: Record<string, unknown>) =>
        path.startsWith("/content?")
          ? { revision: 3 }
          : { sourceId: body.sourceId, revision: 4, deleted: true },
    );
    await retireEpisodeVocabulary(episode);
    await drainVocabularyRetirements();
    expect(mocks.request.mock.calls[1][2]).toMatchObject({
      expectedRevision: 3,
      deleted: true,
    });
  },
);

it(
  "parks unsupported deletions until startup rather than polling an older " +
    "API",
  async () => {
    const { retireEpisodeVocabulary } = await import("./reviewPreparation");
    const { ApiError } = await import("./api");
    mocks.request.mockRejectedValue(new ApiError(404, "not found"));
    await retireEpisodeVocabulary(episode);
    await expect(drainVocabularyRetirements()).rejects.toThrow("not found");
    expect(localStorage.getItem(localStorage.key(0)!)).toBe("unsupported");
    mocks.request.mockClear();
    await drainVocabularyRetirements();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockImplementation(
      async (path: string, _method: string, body: Record<string, unknown>) =>
        path.startsWith("/content?")
          ? null
          : { sourceId: body.sourceId, revision: 1, deleted: true },
    );
    await drainVocabularyRetirements(true);
    expect(localStorage.getItem(localStorage.key(0)!)).toBe("complete");
  },
);
it(
  "keeps deletion pending on server " +
    "errors while permitting local " +
    "removal",
  async () => {
    const { retireEpisodeVocabulary } = await import("./reviewPreparation");
    mocks.request.mockRejectedValue(Error("storage unavailable"));
    await retireEpisodeVocabulary(episode);
    await expect(drainVocabularyRetirements()).rejects.toThrow(
      "storage unavailable",
    );
    expect(localStorage.getItem(localStorage.key(0)!)).toBe("pending");
  },
);
it.each([undefined, { value: { enabled: false } }, { value: true }])(
  "does not upload local transcripts without explicit transcript-sync " +
    "consent: %j",
  async (transcriptSync) => {
    mocks.settings.mockResolvedValue({
      settings: { saviBackgroundReview: { value: true }, transcriptSync },
    });
    await prepareEpisodeVocabulary(episode, sidecar);
    expect(mocks.request).not.toHaveBeenCalled();
  },
);
it("allows offline local deletion while settings are unreachable", async () => {
  const { retireEpisodeVocabulary } = await import("./reviewPreparation");
  mocks.settings.mockRejectedValue(Error("offline"));
  mocks.request.mockRejectedValue(Error("offline"));
  await expect(retireEpisodeVocabulary(episode)).resolves.toBeUndefined();
  expect(localStorage.length).toBeGreaterThan(0);
});
