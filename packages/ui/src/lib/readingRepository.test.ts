import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadTranscriptSync,
  resetTranscriptSync,
  updateTranscriptSync,
} from "./transcriptSyncSettings";
afterEach(resetTranscriptSync);
type Request = NonNullable<ConstructorParameters<typeof ReadingRepository>[2]>;
import { ApiError } from "./api";
import { ReadingRepository, type ReadingCache } from "./readingRepository";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingDocument,
  type ReadingRecord,
} from "./reading";
class Cache implements ReadingCache {
  values = new Map<string, unknown>();
  fail = false;
  async get<T>(key: string) {
    return this.values.get(key) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    if (this.fail) throw Error("disk full");
    this.values.set(key, structuredClone(value));
  }
  async delete(key: string) {
    this.values.delete(key);
  }
  async all<T>(prefix: string) {
    return [...this.values]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v as T);
  }
}
const doc: ReadingDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Test",
  author: "",
  lang: "ja",
  sentences: [{ text: "猫。" }, { text: "犬。" }],
};
function server() {
  let remote: ReadingRecord | undefined;
  let offline = false;
  const calls: string[] = [];
  return {
    set offline(v: boolean) {
      offline = v;
    },
    get remote() {
      return remote;
    },
    calls,
    request: async <T>(
      path: string,
      method: string,
      body: unknown,
    ): Promise<T> => {
      calls.push(method + path);
      if (offline) throw new ApiError(0, "offline");
      if (method === "GET" && !path)
        return { books: remote ? [readingSummary(remote)] : [] } as T;
      if (method === "POST")
        remote ??= {
          document: body as ReadingDocument,
          progress: emptyReadingProgress(),
          version: 1,
          updatedAtMs: 1,
        };
      if (method === "PUT") {
        const b = body as {
          expectedVersion: number;
          progress: ReadingRecord["progress"];
        };
        if (b.expectedVersion !== remote?.version)
          throw new ApiError(409, "conflict");
        remote = {
          ...remote!,
          progress: b.progress,
          version: remote!.version + 1,
        };
      }
      return structuredClone(remote) as T;
    },
  };
}
describe("reading persistence", () => {
  it("resumes on a fresh device after an offline restart", async () => {
    const s = server(),
      disk = new Cache();
    const phone = new ReadingRepository("alice", disk, s.request);
    await phone.add(doc);
    s.offline = true;
    const first = {
      ...emptyReadingProgress(),
      sentence: 1,
      audioMs: 4507,
      bookmarks: [1],
    };
    await phone.save(doc.id, first);
    s.offline = false;
    const other = new ReadingRepository("bob", disk, s.request);
    expect(await other.syncAll()).toBe(false);
    expect(s.remote?.progress).not.toEqual(first);
    const resumed = new ReadingRepository("alice", disk, s.request);
    expect(await resumed.syncAll()).toBe(true);
    const web = new ReadingRepository("alice", new Cache(), s.request);
    expect((await web.open(doc.id)).record.progress).toEqual(first);
    const second = { ...first, sentence: 0, bookmarks: [0], audioMs: 814 };
    await web.save(doc.id, second);
    expect((await resumed.open(doc.id)).record.progress).toEqual(second);
    expect(await resumed.pendingChanges()).toEqual([]);
  });

  it.each([400, 413, 422])(
    "preserves saved offline text, progress and audio on retry HTTP %s",
    async (status) => {
      const s = server(),
        disk = new Cache();
      s.offline = true;
      const phone = new ReadingRepository("alice", disk, s.request);
      await phone.add(doc, new Blob(["audio"]));
      const edit = { ...emptyReadingProgress(), sentence: 1, bookmarks: [1] };
      await phone.save(doc.id, edit, true);
      const retry = new ReadingRepository("alice", disk, async () => {
        throw new ApiError(status, "rejected");
      });
      await expect(retry.syncAll()).rejects.toThrow("rejected");
      expect((await retry.open(doc.id)).record).toMatchObject({
        document: doc,
        progress: edit,
      });
      expect(await retry.hasAudio(doc.id)).toBe(true);
      expect(await retry.pendingChanges()).toHaveLength(1);
    },
  );

  it("indexes old books once for later retries", async () => {
    const s = server(),
      disk = new Cache();
    const first = new ReadingRepository("alice", disk, s.request);
    await first.add(doc);
    const indexed = Object.assign(disk, {
      keys: async (prefix: string) =>
        [...disk.values.keys()].filter((key) => key.startsWith(prefix)),
      putMany: async (pairs: ReadonlyArray<readonly [string, unknown]>) => {
        for (const [key, value] of pairs) await disk.put(key, value);
      },
    });
    const repo = new ReadingRepository("alice", indexed, s.request);
    const get = vi.spyOn(indexed, "get");
    expect(await repo.pendingChanges()).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
    get.mockClear();
    await repo.syncAll();
    expect(get).not.toHaveBeenCalled();
    await repo.save(doc.id, { ...emptyReadingProgress(), sentence: 1 }, true);
    expect(await repo.pendingChanges()).toEqual([
      { id: doc.id, pending: true, captured: false },
    ]);
    await repo.syncAll();
    expect(await repo.pendingChanges()).toEqual([]);
  });
  it("opens an offline book even if its shelf index is damaged", async () => {
    const s = server(),
      cache = new Cache();
    const repository = new ReadingRepository("phone", cache, s.request);
    const book = await repository.add(doc);
    await cache.put("account:phone:index", { incomplete: true });
    s.offline = true;
    const preview = vi.fn();
    const { books } = await repository.list(preview);
    expect(preview).toHaveBeenCalledWith(books);
    expect(books.map((row) => row.id)).toEqual([doc.id]);
    expect(await repository.open(doc.id)).toEqual(book);
  });
  it("keeps newer edits when adding the same revision again", async () => {
    const s = server();
    s.offline = true;
    const cache = new Cache();
    const phone = new ReadingRepository("shared", cache, s.request);
    const initial = { ...emptyReadingProgress(), bookmarks: [0] };
    const first = await phone.add(doc, undefined, initial);
    expect(first.record.progress).toEqual(initial);
    const edited = { ...initial, sentence: 1, bookmarks: [1] };
    await phone.save(doc.id, edited, true);
    const reopened = new ReadingRepository("shared", cache, s.request);
    expect(
      (await reopened.add(doc, undefined, initial)).record.progress,
    ).toEqual(edited);
    s.offline = false;
    await reopened.sync(doc.id);
    const web = new ReadingRepository("shared", new Cache(), s.request);
    expect((await web.open(doc.id)).record.progress).toEqual(edited);
  });
  it("opens the last synced web position offline", async () => {
    const s = server();
    const phone = new ReadingRepository("shared", new Cache(), s.request);
    const web = new ReadingRepository("shared", new Cache(), s.request);
    const first = await phone.add(doc);
    await web.open(doc.id);
    const progress = { ...first.record.progress, sentence: 1, bookmarks: [1] };
    const saved = await web.save(doc.id, progress);
    expect((await phone.list()).books[0].progress).toEqual(progress);
    s.offline = true;
    expect((await phone.list()).books[0].progress).toEqual(progress);
    const opened = await phone.open(doc.id);
    expect(opened.record.document).toEqual(doc);
    expect(opened.record.progress).toEqual(progress);
    expect(opened.record.version).toBe(saved.record.version);
    await phone.save(doc.id, { ...progress, bookmarks: [] }, true);
    s.offline = false;
    expect((await phone.sync(doc.id)).pending).toBe(false);
    expect((await web.open(doc.id)).record.progress.bookmarks).toEqual([]);
  });
  it("keeps edits made during an offline open", async () => {
    const cache = new Cache();
    const s = server();
    const phone = new ReadingRepository("shared", cache, s.request);
    const { record } = await phone.add(doc);
    let started!: () => void;
    let fail!: (reason: Error) => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const opening = new ReadingRepository("shared", cache, async () => {
      started();
      return new Promise((_resolve, reject) => {
        fail = reject;
      });
    }).open(doc.id);
    await waiting;
    const edit = { ...record.progress, sentence: 1, bookmarks: [1] };
    await phone.save(doc.id, edit, true);
    fail(new ApiError(0, "offline"));
    const result = await opening;
    expect(result.pending).toBe(true);
    expect(result.record.progress).toEqual(edit);
    expect((await phone.sync(doc.id)).record.progress).toEqual(edit);
  });
  it("an idle phone preserves newer web edits", async () => {
    const s = server();
    const phone = new ReadingRepository("same-account", new Cache(), s.request);
    const web = new ReadingRepository("same-account", new Cache(), s.request);
    const first = await phone.add(doc);
    const opened = await web.open(doc.id);
    const edited = { ...opened.record.progress, bookmarks: [1], sentence: 1 };
    await web.save(doc.id, edited);
    const count = s.calls.length;
    await phone.save(doc.id, first.record.progress, true);
    await phone.sync(doc.id);
    expect(s.calls).toHaveLength(count);
    expect((await phone.open(doc.id)).record.progress).toEqual(edited);
  });
  it(
    "recovers an offline import, audio and latest progress after reload, " +
      "within one account",
    async () => {
      const cache = new Cache(),
        s = server();
      s.offline = true;
      const first = new ReadingRepository("alice", cache, s.request);
      expect((await first.add(doc, new Blob(["audio"]))).pending).toBe(true);
      await first.save(doc.id, {
        ...emptyReadingProgress(),
        sentence: 1,
        audioMs: 500,
      });
      const reloaded = new ReadingRepository("alice", cache, s.request);
      expect((await reloaded.open(doc.id)).record.progress.sentence).toBe(1);
      expect((await reloaded.audio(doc.id))?.size).toBe(5);
      expect(
        await new ReadingRepository("bob", cache, s.request).audio(doc.id),
      ).toBeUndefined();
      s.offline = false;
      await reloaded.syncAll();
      expect(s.remote?.progress.sentence).toBe(1);
      expect((await reloaded.open(doc.id)).pending).toBe(false);
    },
  );
  it(
    "serializes rapid progress saves and requires explicit resolution of a " +
      "newer device",
    async () => {
      const cache = new Cache(),
        s = server(),
        a = new ReadingRepository("a", cache, s.request);
      await a.add(doc);
      await Promise.all([
        a.save(doc.id, { ...emptyReadingProgress(), audioMs: 100 }),
        a.save(doc.id, { ...emptyReadingProgress(), audioMs: 200 }),
      ]);
      expect(s.remote?.progress.audioMs).toBe(200);
      const b = new ReadingRepository("a", new Cache(), s.request);
      await b.open(doc.id);
      await b.save(doc.id, { ...emptyReadingProgress(), sentence: 1 });
      await expect(
        a.save(doc.id, emptyReadingProgress()),
      ).rejects.toMatchObject({
        status: 409,
      });
      expect((await a.open(doc.id)).pending).toBe(true);
      expect((await a.useCloudVersion(doc.id)).progress.sentence).toBe(1);
      expect((await a.open(doc.id)).pending).toBe(false);
    },
  );
  it(
    "does not hide disk errors or authentication failures as offline " +
      "success",
    async () => {
      const cache = new Cache(),
        s = server(),
        a = new ReadingRepository("a", cache, s.request);
      await a.add(doc);
      const broken = new ReadingRepository("a", cache, async <T>() => {
        throw new ApiError(401, "expired");
        return undefined as T;
      });
      await expect(
        broken.save(doc.id, emptyReadingProgress()),
      ).rejects.toMatchObject({ status: 401 });
      const writeFails = new ReadingRepository(
        "a",
        cache,
        async <T>(...args: Parameters<typeof s.request>) => {
          const r = await s.request<T>(...args);
          cache.fail = true;
          return r;
        },
      );
      await expect(writeFails.sync(doc.id)).rejects.toThrow("disk full");
    },
  );
});

it(
  "reopening the bundled story never resets existing progress or " +
    "overwrites immutable text",
  async () => {
    const cache = new Cache(),
      s = server(),
      r = new ReadingRepository("sample", cache, s.request);
    await r.add(doc);
    await r.save(doc.id, {
      ...emptyReadingProgress(),
      sentence: 1,
      audioMs: 800,
    });
    const again = await r.add(doc);
    expect(again.record.progress.sentence).toBe(1);
    expect(s.remote?.progress.audioMs).toBe(800);
    const anotherDevice = new ReadingRepository(
      "sample",
      new Cache(),
      s.request,
    );
    expect((await anotherDevice.add(doc)).record.progress.sentence).toBe(1);
    await expect(r.add({ ...doc, title: "different" })).rejects.toThrow(
      /different content/i,
    );
  },
);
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
it("a conflicting book does not block syncing another import", async () => {
  const cache = new Cache(),
    s = server();
  let offline = true;
  const r = new ReadingRepository(
    "batch",
    cache,
    async <T>(path: string, method: string, body: unknown) => {
      if (offline) throw new ApiError(0, "offline");
      if ((body as ReadingDocument)?.id === doc.id || path.includes(doc.id))
        throw new ApiError(409, "another device");
      return s.request<T>(path, method, body);
    },
  );
  await r.add(doc);
  const other = { ...doc, id: "22222222-2222-4222-8222-222222222222" };
  await r.add(other);
  offline = false;
  await expect(r.syncAll()).rejects.toThrow();
  expect(s.remote?.document.id).toBe(other.id);
});
it(
  "removes a rejected new import instead " +
    "of leaving it permanently pending",
  async () => {
    const cache = new Cache();
    const r = new ReadingRepository("rejected", cache, async <T>() => {
      throw new ApiError(400, "invalid reading");
      return undefined as T;
    });
    await expect(r.add(doc, new Blob(["audio"]))).rejects.toMatchObject({
      status: 400,
    });
    expect(await cache.all("account:rejected:book:")).toEqual([]);
    expect(await cache.get("account:rejected:audio:" + doc.id)).toBeUndefined();
  },
);
it.each([401, 409])(
  "preserves a pending import and its audio after status %s",
  async (status) => {
    const cache = new Cache();
    const r = new ReadingRepository("recoverable", cache, async <T>() => {
      throw new ApiError(status, "recoverable account state");
      return undefined as T;
    });
    await expect(r.add(doc, new Blob(["audio"]))).rejects.toMatchObject({
      status,
    });
    expect(await cache.all("account:recoverable:book:")).toHaveLength(1);
    expect(
      await cache.get("account:recoverable:audio:" + doc.id),
    ).toBeDefined();
  },
);
it(
  "reconciles a committed write whose response was lost before saving " +
    "newer progress",
  async () => {
    const cache = new Cache(),
      s = server(),
      r = new ReadingRepository("reconcile", cache, s.request);
    await r.add(doc);
    let loseResponse = true;
    const uncertain = new ReadingRepository(
      "reconcile",
      cache,
      async <T>(...args: Parameters<typeof s.request>) => {
        const result = await s.request<T>(...args);
        if (args[1] === "PUT" && loseResponse) {
          loseResponse = false;
          throw new ApiError(0, "response lost");
        }
        return result;
      },
    );
    expect(
      (
        await uncertain.save(doc.id, {
          ...emptyReadingProgress(),
          audioMs: 100,
        })
      ).pending,
    ).toBe(true);
    const saved = await uncertain.save(doc.id, {
      ...emptyReadingProgress(),
      audioMs: 200,
    });
    expect(saved.pending).toBe(false);
    expect(saved.record.progress.audioMs).toBe(200);
    expect(s.remote?.progress.audioMs).toBe(200);
  },
);
it(
  "uses the local book during a cloud outage but still reports an expired " +
    "account",
  async () => {
    const cache = new Cache(),
      s = server(),
      r = new ReadingRepository("outage", cache, s.request);
    await r.add(doc);
    const unavailable = new ReadingRepository("outage", cache, async () => {
      throw new ApiError(503, "maintenance");
    });
    expect((await unavailable.open(doc.id)).record.document.id).toBe(doc.id);
    const expired = new ReadingRepository("outage", cache, async () => {
      throw new ApiError(401, "expired");
    });
    await expect(expired.open(doc.id)).rejects.toMatchObject({ status: 401 });
  },
);

it(
  "checks audio presence using keys " + "without loading audiobook bytes",
  async () => {
    const cache = new Cache();
    const keys: string[] = [];
    const keyed = Object.assign(cache, {
      has: async (key: string) => {
        keys.push(key);
        return key.endsWith(":audio:present");
      },
    });
    cache.get = async () => {
      throw Error("Audio bytes must not be read by the library");
    };
    const repository = new ReadingRepository("presence-test", keyed);
    expect(await repository.hasAudio("present")).toBe(true);
    expect(await repository.hasAudio("missing")).toBe(false);
    expect(keys).toEqual([
      "account:presence-test:audio:present",
      "account:presence-test:audio:missing",
    ]);
    expect(await repository.localAudioIds(["present", "missing"])).toEqual(
      new Set(["present"]),
    );
  },
);

it.each([false, true])(
  "keeps a local checkpoint written during slow sync (network failure: %s)",
  async (fail) => {
    const cache = new Cache(),
      s = server();
    let release!: () => void,
      entered!: () => void,
      slow = false;
    const waiting = new Promise<void>((r) => (entered = r));
    const r = new ReadingRepository(
      "checkpoint",
      cache,
      async <T>(...args: Parameters<typeof s.request>) => {
        if (slow && args[1] === "PUT") {
          entered();
          await new Promise<void>((r) => (release = r));
          if (fail) throw new ApiError(0, "offline");
        }
        return s.request<T>(...args);
      },
    );
    await r.add(doc);
    await r.save(doc.id, { ...emptyReadingProgress(), audioMs: 100 }, true);
    slow = true;
    const sync = r.sync(doc.id);
    await waiting;
    await r.save(
      doc.id,
      { ...emptyReadingProgress(), sentence: 1, audioMs: 200 },
      true,
    );
    release();
    await sync;
    const reloaded = new ReadingRepository("checkpoint", cache, s.request);
    expect((await reloaded.open(doc.id)).record.progress.audioMs).toBe(200);
    await reloaded.sync(doc.id);
    expect(s.remote?.progress.audioMs).toBe(200);
  },
);

it("does not let a slow open overwrite a newer local checkpoint", async () => {
  const cache = new Cache(),
    s = server();
  let slow = false,
    entered!: () => void,
    release!: () => void;
  const waiting = new Promise<void>((r) => (entered = r));
  const r = new ReadingRepository(
    "open-race",
    cache,
    async <T>(...args: Parameters<typeof s.request>) => {
      const result = await s.request<T>(...args);
      if (slow && args[1] === "GET") {
        entered();
        await new Promise<void>((r) => (release = r));
      }
      return result;
    },
  );
  await r.add(doc);
  slow = true;
  const opening = r.open(doc.id);
  await waiting;
  await r.save(doc.id, { ...emptyReadingProgress(), sentence: 1 }, true);
  release();
  expect((await opening).record.progress.sentence).toBe(1);
  expect((await r.open(doc.id)).pending).toBe(true);
});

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

it(
  "shows the first local books while " +
    "reading the rest and checking " +
    "the cloud",
  async () => {
    let halfway!: () => void;
    let finishScan!: () => void;
    const previewReady = new Promise<void>((resolve) => {
      halfway = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      finishScan = resolve;
    });
    class SlowCache extends Cache {
      scans = 0;
      async scan<T>(prefix: string, visit: (row: T) => void) {
        this.scans++;
        const rows = await this.all<T>(prefix);
        for (const [index, row] of rows.entries()) {
          visit(row);
          if (index === 7) {
            halfway();
            await gate;
          }
        }
      }
    }
    const cache = new SlowCache();
    const local: ReadingRecord[] = [];
    for (let i = 0; i < 12; i++) {
      const record = {
        document: { ...doc, id: String(i), origin: "device-capture" as const },
        version: 1,
        progress: emptyReadingProgress(),
        updatedAtMs: i,
      };
      local.push(record);
      await cache.put("account:projection:book:" + i, {
        record,
        pending: i === 1,
      });
    }
    const remote = local.map(readingSummary);
    remote[0] = { ...remote[0], version: 2, title: "New cloud title" };
    await cache.put("account:projection:index", remote);
    const request = vi.fn(async () => ({ books: remote }));
    const repo = new ReadingRepository("projection", cache, request as Request);
    const preview = vi.fn();
    const result = repo.list(preview);
    await previewReady;
    expect(request).toHaveBeenCalledOnce();
    expect(preview.mock.calls[0][0]).toHaveLength(8);
    expect(preview.mock.calls[0][0][0].title).toBe("New cloud title");
    finishScan();
    const list = await result;
    expect(list.books).toHaveLength(12);
    expect(list.pending).toBe(1);
    expect(list.candidates.map((book) => book.id)).toEqual(["1"]);
    const read = vi.spyOn(cache, "get");
    expect(await repo.syncAll(list.candidates)).toBe(false);
    expect(cache.scans).toBe(1);
    expect(read).not.toHaveBeenCalled();
  },
);

it(
  "withholds local previews when the " + "cloud has already refused access",
  async () => {
    const cache = new Cache();
    await cache.put("account:denied:book:" + doc.id, {
      record: {
        document: doc,
        progress: emptyReadingProgress(),
        version: 1,
        updatedAtMs: 1,
      },
      pending: false,
    });
    const denied = new ApiError(403, "Account unavailable");
    const repo = new ReadingRepository("denied", cache, async () => {
      throw denied;
    });
    const preview = vi.fn();
    await expect(repo.list(preview)).rejects.toBe(denied);
    expect(preview).not.toHaveBeenCalled();
  },
);

it("saves progress when a lookup entry exceeds the quota", async () => {
  const s = server();
  s.offline = true;
  const cache = Object.assign(new Cache(), {
    putMany: vi.fn(async () => {
      throw Error("index quota reached");
    }),
  });
  const repo = new ReadingRepository("small-device", cache, s.request);
  await repo.add(doc);
  const edited = { ...emptyReadingProgress(), sentence: 1, bookmarks: [1] };
  await repo.save(doc.id, edited, true);
  expect(cache.putMany).toHaveBeenCalled();
  const reopened = new ReadingRepository("small-device", cache, s.request);
  expect((await reopened.open(doc.id)).record.progress).toEqual(edited);
});
