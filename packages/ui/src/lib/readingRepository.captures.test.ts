import {
  Cache,
  doc,
  server,
  type Request,
} from "./readingRepository.testFixtures";
import { expect, it, vi } from "vitest";
import {
  loadTranscriptSync,
  resetTranscriptSync,
  updateTranscriptSync,
} from "./transcriptSyncSettings";
import { ReadingRepository } from "./readingRepository";
import {
  emptyReadingProgress,
  type ReadingDocument,
  type ReadingRecord,
} from "./reading";

it(
  "keeps captured-show transcripts " + "local when transcript sync is off",
  async () => {
    const cache = new Cache();
    const request = async <T>() => {
      throw Error("cloud request must not run");
      return undefined as T;
    };
    const episodeDocument: ReadingDocument = {
      ...doc,
      source: {
        kind: "episode",
        episodeKey: "show/episode",
        episodeId: "episode",
        captureId: "capture",
        showKey: "show",
        showTitle: "Show",
        transcriptHash: "a".repeat(64),
        sidecarHash: "b".repeat(64),
        audioMd5: null,
        adapterVersion: 1,
        transcriptScope: "raw-track",
        audioCoverage: "partial",
      },
    };
    const result = await new ReadingRepository(
      "private",
      cache,
      request as Request,
    ).add(episodeDocument);
    expect(result.pending).toBe(true);
    expect(await cache.all("account:private:book:")).toHaveLength(1);
  },
);

it(
  "keeps device-capture transcripts and later progress local without " +
    "consent",
  async () => {
    const cache = new Cache();
    const request = vi.fn(async <T>() => {
      throw Error("must remain local");
      return undefined as T;
    });
    const repo = new ReadingRepository("capture", cache, request as Request);
    const captureDoc = { ...doc, origin: "device-capture" as const };
    expect((await repo.add(captureDoc)).pending).toBe(true);
    await repo.save(doc.id, { ...emptyReadingProgress(), sentence: 1 });
    await new ReadingRepository("capture", cache, request as Request).syncAll();
    expect(request).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "requires capture capability before upload (supported: %s)",
  async (supported) => {
    await loadTranscriptSync({
      getSettings: async () => ({
        settings: { transcriptSync: { value: { enabled: true } } },
      }),
    } as never);
    const cache = new Cache(),
      s = server();
    const request = vi.fn(
      async <T>(path: string, method: string, body: unknown) => {
        if (method === "GET" && !path)
          return {
            capabilities: supported
              ? ["device-capture-reading-v1"]
              : ["episode-reading-v1"],
          } as T;
        return s.request<T>(path, method, body);
      },
    );
    const repo = new ReadingRepository("capture", cache, request as Request);
    const saved = await repo.add({ ...doc, origin: "device-capture" });
    expect(saved.pending).toBe(!supported);
    expect(s.calls.includes("POST")).toBe(supported);
    if (supported) {
      resetTranscriptSync();
      s.calls.length = 0;
      await new ReadingRepository("capture", cache, request as Request).save(
        doc.id,
        { ...emptyReadingProgress(), sentence: 1 },
      );
      expect(s.calls).toEqual([]);
    }
  },
);
it("rechecks consent after a delayed capability response", async () => {
  await loadTranscriptSync({
    getSettings: async () => ({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
  } as never);
  const request = vi.fn(async <T>() => {
    resetTranscriptSync();
    return { capabilities: ["device-capture-reading-v1"] } as T;
  });
  const saved = await new ReadingRepository(
    "capture",
    new Cache(),
    request as Request,
  ).add({ ...doc, origin: "device-capture" });
  expect(saved.pending).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
});
it("syncs opted-in captures with a single capability check", async () => {
  const cache = new Cache();
  const documents = new Map<string, ReadingDocument>();
  let checks = 0;
  const repo = new ReadingRepository(
    "batch",
    cache,
    async <T>(path: string, method: string, body: unknown) => {
      if (!path && method === "GET") {
        checks++;
        return { capabilities: ["device-capture-reading-v1"] } as T;
      }
      if (method === "POST") {
        const book = body as ReadingDocument;
        documents.set(book.id, book);
        return {
          document: book,
          version: 1,
          progress: emptyReadingProgress(),
        } as T;
      }
      const { progress } = body as Pick<ReadingRecord, "progress">;
      return {
        document: documents.get(path.slice(1)),
        version: 2,
        progress,
      } as T;
    },
  );
  for (const id of [doc.id, "22222222-2222-4222-8222-222222222222"])
    await repo.add({ ...doc, origin: "device-capture", id });
  expect(checks).toBe(0);
  expect(documents.size).toBe(0);
  await loadTranscriptSync({
    getSettings: async () => ({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
  } as never);
  await repo.syncAll();
  expect(checks).toBe(1);
  expect(documents.size).toBe(2);
  expect(await repo.pendingChanges()).toEqual([]);
});

it("keeps a capture local when its opt-out cannot sync", async () => {
  const api = {
    baseUrl: "https://capture.test",
    token: "dev:privacy-choice",
    getSettings: async () => ({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
    putSetting: vi.fn().mockRejectedValue(Error("offline")),
  };
  await loadTranscriptSync(api as never);
  const methods: string[] = [];
  const request = vi.fn(async <T>(_path: string, method: string) => {
    methods.push(method);
    if (method !== "GET") throw Error("Unexpected upload");
    await expect(updateTranscriptSync(api as never, false)).rejects.toThrow(
      "offline",
    );
    return { capabilities: ["device-capture-reading-v1"] } as T;
  });
  const repo = new ReadingRepository(
    "capture",
    new Cache(),
    request as Request,
  );
  const saved = await repo.add({ ...doc, origin: "device-capture" });
  await repo.save(doc.id, { ...emptyReadingProgress(), sentence: 1 });
  await repo.syncAll();
  expect(saved.pending).toBe(true);
  expect(methods).toEqual(["GET"]);
});
