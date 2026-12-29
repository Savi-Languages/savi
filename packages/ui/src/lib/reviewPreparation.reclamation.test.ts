import {
  mocks,
  episode,
  sidecar,
  resolve,
} from "./reviewPreparation.testFixtures";
import { ApiError } from "./api";
import { expect, it, vi } from "vitest";
import {
  prepareEpisodeVocabulary,
  prepareLibraryVocabulary,
  drainVocabularyRetirements,
} from "./reviewPreparation";
import type { Sidecar } from "./types";

it(
  "replays a persisted deletion after reload and never prepares that " +
    "source again",
  async () => {
    const { retireEpisodeVocabulary } = await import("./reviewPreparation");
    mocks.request.mockRejectedValue(Error("offline"));
    await retireEpisodeVocabulary(episode);
    await expect(drainVocabularyRetirements()).rejects.toThrow("offline");
    vi.resetModules();
    const fresh = await import("./reviewPreparation");
    mocks.request.mockImplementation(
      async (path: string, _method: string, body: Record<string, unknown>) =>
        path.startsWith("/content?")
          ? { revision: 7 }
          : { sourceId: body.sourceId, revision: 8, deleted: true },
    );
    await fresh.drainVocabularyRetirements();
    expect(localStorage.getItem(localStorage.key(0)!)).toBe("complete");
    mocks.request.mockClear();
    mocks.settings.mockResolvedValue({
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    });
    expect(await fresh.prepareEpisodeVocabulary(episode, sidecar)).toBe(false);
    expect(mocks.request).not.toHaveBeenCalled();
  },
);
it("keeps media when the deletion intent cannot be saved durably", async () => {
  const { retireEpisodeVocabulary } = await import("./reviewPreparation");
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw Error("quota");
  });
  await expect(retireEpisodeVocabulary(episode)).rejects.toThrow(
    "Media has not been removed",
  );
  expect(mocks.request).not.toHaveBeenCalled();
});
it(
  "stops " +
    "upload if " +
    "transcript consent " +
    "is revoked between " +
    "batches",
  async () => {
    const allowed = {
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    };
    mocks.settings
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce(allowed)
      .mockResolvedValue({
        settings: { saviBackgroundReview: { value: true } },
      });
    mocks.request.mockResolvedValue({
      analysisIds: Array(100).fill("id"),
      status: "staged",
      contentVersioning: 1,
    });
    expect(
      await prepareEpisodeVocabulary(episode, {
        ...sidecar,
        lines: Array(101).fill(sidecar.lines[0]),
      }),
    ).toBe(false);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  },
);

it("does not replay another account or backend deletion", async () => {
  const { api: client } = await import("./instances");
  const api = client as unknown as { token: string; baseUrl: string };
  const fresh = await import("./reviewPreparation");
  const token = api.token;
  const base = api.baseUrl;
  mocks.request.mockRejectedValue(Error("offline"));
  await fresh.retireEpisodeVocabulary(episode);
  await expect(fresh.drainVocabularyRetirements()).rejects.toThrow("offline");
  mocks.request.mockClear();
  try {
    api.token = "e30.eyJpc3MiOiJ0ZXN0Iiwic3ViIjoib3RoZXIifQ.test";
    await fresh.drainVocabularyRetirements();
    api.token = token;
    api.baseUrl = "https://other.invalid";
    await fresh.drainVocabularyRetirements();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(localStorage.getItem(localStorage.key(0)!)).toBe("pending");
  } finally {
    api.token = token;
    api.baseUrl = base;
  }
});
it(
  "drains a second " +
    "deletion added while " +
    "the first request is in " +
    "flight",
  async () => {
    const fresh = await import("./reviewPreparation");
    let release!: (value: { revision: number }) => void;
    mocks.request.mockImplementation(
      async (path: string, _method: string, body: Record<string, unknown>) =>
        path.startsWith("/content?")
          ? { revision: 1 }
          : { sourceId: body.sourceId, revision: 2, deleted: true },
    );
    mocks.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await fresh.retireEpisodeVocabulary(episode);
    await fresh.retireEpisodeVocabulary({ ...episode, captureId: "second" });
    release({ revision: 1 });
    await fresh.drainVocabularyRetirements();
    expect(
      mocks.request.mock.calls
        .filter((call) => call[1] === "PUT")
        .map((call) => call[2].episodeId),
    ).toEqual(["netflix_1", "second"]);
  },
);
it("leaves an unacknowledged deletion queued", async () => {
  const fresh = await import("./reviewPreparation");
  mocks.request
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ sourceId: "wrong", revision: 1, deleted: true });
  await fresh.retireEpisodeVocabulary(episode);
  await expect(fresh.drainVocabularyRetirements()).rejects.toThrow(
    "acknowledgment",
  );
  expect(localStorage.getItem(localStorage.key(0)!)).toBe("pending");
});

it("one failed source does not block unrelated queued deletions", async () => {
  const fresh = await import("./reviewPreparation");
  mocks.request.mockRejectedValue(Error("offline"));
  await fresh.retireEpisodeVocabulary(episode);
  await expect(fresh.drainVocabularyRetirements()).rejects.toThrow();
  mocks.request.mockImplementation(
    async (path: string, _method: string, body: Record<string, unknown>) => {
      if (path.includes("netflix_1")) throw Error("source unavailable");
      return path.startsWith("/content?")
        ? null
        : { sourceId: body.sourceId, revision: 1, deleted: true };
    },
  );
  await fresh.retireEpisodeVocabulary({ ...episode, captureId: "second" });
  await expect(fresh.drainVocabularyRetirements()).rejects.toThrow();
  const statuses = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.getItem(localStorage.key(i)!),
  );
  expect(statuses.sort()).toEqual(["complete", "pending"]);
});

function allowPreparation() {
  mocks.settings.mockResolvedValue({
    settings: {
      saviBackgroundReview: { value: true },
      transcriptSync: { value: { enabled: true } },
    },
  });
}

it("leaves a concurrent extension pending after a possible trim", async () => {
  allowPreparation();
  mocks.request
    .mockResolvedValueOnce({
      analysisIds: ["a", "b", "c"],
      status: "staged",
      contentVersioning: 1,
    })
    .mockRejectedValueOnce(new ApiError(409, "Conflict"))
    .mockResolvedValueOnce({ revision: 2, analysisIds: ["a", "b"] });
  const extended = {
    lines: [0, 1, 2].map((index) => ({
      ...sidecar.lines[0],
      index,
      sourceStartMs: index * 1000,
    })),
  } as Sidecar;
  await expect(prepareEpisodeVocabulary(episode, extended)).rejects.toThrow(
    "conflicts",
  );
  expect(mocks.request).toHaveBeenCalledTimes(3);
});

it("does not acknowledge a different sidecar in flight", async () => {
  allowPreparation();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  mocks.settings.mockImplementationOnce(async () => {
    await gate;
    return {
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    };
  });
  const first = prepareEpisodeVocabulary(episode, sidecar);
  const second = prepareEpisodeVocabulary(episode, {
    ...sidecar,
    lines: [{ ...sidecar.lines[0], text: "食べます" }],
  });
  release();
  await Promise.all([first, second]);
  const sent = mocks.request.mock.calls
    .filter(([path]) => path === "/prepare")
    .map(([, , body]) => body.lines[0].lineText);
  expect(sent.sort()).toEqual(["食べました", "食べます"].sort());
});

it.each(["account", "revision"])("keeps a new %s scan", async (change) => {
  allowPreparation();
  const { api } = await import("./instances");
  const client = api as unknown as { token: string };
  const original = client.token;
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  mocks.settings.mockImplementationOnce(async () => {
    await gate;
    return {
      settings: {
        saviBackgroundReview: { value: true },
        transcriptSync: { value: { enabled: true } },
      },
    };
  });
  resolve.mockResolvedValue(sidecar);
  try {
    const first = prepareLibraryVocabulary([episode]);
    if (change === "account")
      client.token = "e30.eyJpc3MiOiJ0ZXN0Iiwic3ViIjoib3RoZXIifQ.test";
    const next = { ...episode, lineCount: 2 };
    const second = prepareLibraryVocabulary([next]);
    release();
    await Promise.all([first, second]);
    expect(resolve).toHaveBeenCalledTimes(change === "account" ? 1 : 2);
    expect(resolve).toHaveBeenLastCalledWith(next);
  } finally {
    release();
    client.token = original;
  }
});

it("uses acknowledged revisions when storage writes fail", async () => {
  allowPreparation();
  const source = { ...episode, captureId: "quota" };
  // Seed only this cursor. A value for a retirement key blocks the upload.
  const cursor =
    "savi.review-content:" +
    JSON.stringify(["https://test.invalid", "test", "user", "captured:quota"]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === cursor ? "1" : null),
    setItem: () => {
      throw Error("quota");
    },
    length: 0,
  });
  mocks.request.mockImplementation(async (path, _method, body) =>
    path === "/prepare"
      ? { analysisIds: ["a"], status: "staged", contentVersioning: 1 }
      : { ...body, revision: body.expectedRevision + 1 },
  );
  await expect(prepareEpisodeVocabulary(source, sidecar)).resolves.toBe(true);
  await expect(
    prepareEpisodeVocabulary(source, {
      ...sidecar,
      lines: [{ ...sidecar.lines[0], text: "食べます" }],
    }),
  ).resolves.toBe(true);
  expect(mocks.request).toHaveBeenCalledTimes(4);
  const revisions = mocks.request.mock.calls
    .filter(([path, method]) => path === "/content" && method === "PUT")
    .map(([, , body]) => body.expectedRevision);
  expect(revisions).toEqual([1, 2]);
});
