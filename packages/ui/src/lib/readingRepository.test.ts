import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadTranscriptSync,
  resetTranscriptSync,
  updateTranscriptSync,
} from "./transcriptSyncSettings";
afterEach(resetTranscriptSync);
type Request = NonNullable<ConstructorParameters<typeof ReadingRepository>[2]>;
import * as settings from "./audioSyncSettings";
import { loadReadingAudio, uploadReadingAudio } from "./readingAudio";
import { api, drive } from "./instances";
import { readingAccountScope } from "./readingRepository";
import { DriveClient } from "./drive";
import { ApiError } from "./api";
import {
  ReadingRepository,
  reconcileReadingProgress,
  type ReadingAudioStorage,
  type ReadingCache,
} from "./readingRepository";
import {
  emptyReadingProgress,
  parseReadingImport,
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
describe("choosing a reading position", () => {
  afterEach(() => api.setToken(""));
  async function setup() {
    api.setToken("dev:alice");
    const cloud = server();
    const cache = new Cache();
    const first = new ReadingRepository(undefined, cache, cloud.request);
    const second = new ReadingRepository(undefined, new Cache(), cloud.request);
    await first.add(doc);
    await second.open(doc.id);
    await first.save(
      doc.id,
      {
        ...emptyReadingProgress(),
        sentence: 1,
        bookmarks: [1],
        audioMs: 4400,
        lastReadAtMs: 200,
      },
      true,
    );
    await second.save(doc.id, {
      ...emptyReadingProgress(),
      bookmarks: [0],
      audioMs: 900,
      lastReadAtMs: 300,
    });
    const local = (await cache.get<{ record: ReadingRecord }>(
      "account:" + first.scope + ":book:" + doc.id,
    ))!.record;
    const remote = await first.previewProgress(doc.id);
    return { cloud, cache, first, second, local, remote };
  }
  it.each(["device", "cloud"] as const)(
    "reopens the selected %s place and merged bookmarks on both devices",
    async (choice) => {
      const { first, second, local, remote, cloud } = await setup();
      const expected = {
        ...(choice === "device" ? local : remote).progress,
        bookmarks: [0, 1],
      };
      const result = await first.resolvePlace(local, remote, choice);
      expect(result.progress).toEqual(expected);
      expect((await second.open(doc.id)).record.progress).toEqual(expected);
      expect((await first.open(doc.id)).record.progress).toEqual(expected);
      expect(cloud.remote?.version).toBe(remote.version + 1);
    },
  );
  it("rejects a different transcript before preview", async () => {
    const { first, cloud } = await setup();
    cloud.remote!.document = structuredClone(doc);
    cloud.remote!.document.sentences[0].text = "Replacement";
    await expect(first.previewProgress(doc.id)).rejects.toThrow(/changed/);
  });
  it("rejects a preview and a choice after an account switch", async () => {
    const { first, cloud, local, remote } = await setup();
    api.setToken("dev:bob");
    await expect(first.previewProgress(doc.id)).rejects.toThrow(/Account/);
    await expect(first.resolvePlace(local, remote, "device")).rejects.toThrow(
      /Account/,
    );
    expect(cloud.remote).toEqual(remote);
  });
  it("detects a newer edit before trying a write", async () => {
    const { first, second, local, remote, cloud } = await setup();
    await second.save(doc.id, { ...remote.progress, audioMs: 1400 });
    cloud.calls.length = 0;
    await expect(first.resolvePlace(local, remote, "device")).rejects.toThrow(
      /changed/,
    );
    expect(cloud.calls.some((c) => c.startsWith("PUT"))).toBe(false);
    expect(cloud.remote!.progress.audioMs).toBe(1400);
  });
  it("retries a lost reply without a second write", async () => {
    const { cache, cloud, local, remote } = await setup();
    const interrupted = new ReadingRepository(
      undefined,
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        const result = await cloud.request<T>(path, method, body);
        if (method === "PUT") throw new ApiError(0, "lost reply");
        return result;
      },
    );
    cloud.calls.length = 0;
    await expect(
      interrupted.resolvePlace(local, remote, "device"),
    ).rejects.toThrow();
    const saved = await interrupted.resolvePlace(local, remote, "device");
    expect(saved.progress.audioMs).toBe(4400);
    expect(cloud.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(1);
  });
});

describe("reading persistence", () => {
  it("returns cached summaries without waiting for the network", async () => {
    const cache = new Cache();
    const cached: ReadingRecord = {
      document: doc,
      progress: { ...emptyReadingProgress(), sentence: 1 },
      version: 1,
      updatedAtMs: 1,
    };
    await cache.put("account:quick:book:" + doc.id, {
      record: cached,
      pending: false,
    });
    let requested = false;
    const repository = new ReadingRepository("quick", cache, async <T>() => {
      requested = true;
      return new Promise<T>(() => {});
    });

    const result = await repository.listCached();

    expect(result.books).toHaveLength(1);
    expect(result.books[0].progress.sentence).toBe(1);
    expect(requested).toBe(false);
  });

  it(
    "keeps a new local edit while " + "acknowledging restored progress",
    async () => {
      const remote = server();
      const first = new ReadingRepository("alice", new Cache(), remote.request);
      const restored = {
        ...emptyReadingProgress(),
        sentence: 1,
        bookmarks: [1],
      };
      await first.add(doc);
      await first.save(doc.id, restored);
      const cache = new Cache();
      const other = new ReadingRepository("alice", cache, remote.request);
      const edit = { ...restored, bookmarks: [0] };
      const request: Request = async <T>(
        path: string,
        method: string,
        body: unknown,
      ) => {
        if (method === "PUT") await other.save(doc.id, edit, true);
        return remote.request<T>(path, method, body);
      };
      const second = new ReadingRepository("alice", cache, request);
      const saved = await second.add(doc);
      expect(saved.pending).toBe(true);
      expect(saved.record.progress).toEqual(edit);
      expect(remote.remote?.progress).toEqual(restored);
      await other.sync(doc.id);
      expect(remote.remote?.progress).toEqual(edit);
      expect(await other.pendingChanges()).toEqual([]);
    },
  );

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
    s.offline = true;
    await uncertain.save(doc.id, {
      ...emptyReadingProgress(),
      bookmarks: [1],
    });
    s.offline = false;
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

it("blocks stale tab bookmarks and automatic position saves", async () => {
  const cache = new Cache();
  const s = server();
  const first = new ReadingRepository("tabs", cache, s.request);
  const second = new ReadingRepository("tabs", cache, s.request);
  await first.add(doc);
  const stale = { current: (await second.open(doc.id)).record.progress };
  await first.save(doc.id, { ...stale.current, bookmarks: [1] });
  const calls = s.calls.length;
  await second.save(doc.id, stale.current, stale);
  expect(s.calls).toHaveLength(calls);
  for (const patch of [{ audioMs: 3000 }, { bookmarks: [0] }]) {
    await expect(
      second.save(doc.id, { ...stale.current, ...patch }, stale),
    ).rejects.toMatchObject({ status: 409 });
  }
  expect(s.remote?.progress.bookmarks).toEqual([1]);
});

it("a late audio restore returns and retains the replacement", async () => {
  const cache = new Cache();
  const repo = new ReadingRepository("audio", cache);
  expect(await repo.audio(doc.id)).toBeUndefined();
  await repo.setAudio(doc.id, new Blob(["new"]));
  const loaded = await repo.restoreAudio(doc.id, new Blob(["old"]));
  expect(await loaded.text()).toBe("new");
  const fresh = new ReadingRepository("audio", cache);
  expect(await (await fresh.audio(doc.id))?.text()).toBe("new");
});

it.each([400, 413, 422])(
  "retains offline books, bookmarks and audio after rejection %s",
  async (status) => {
    const cache = new Cache();
    const s = server();
    s.offline = true;
    const repo = new ReadingRepository("offline", cache, s.request);
    await repo.add(doc, new Blob(["recording"]));
    await repo.save(doc.id, { ...emptyReadingProgress(), bookmarks: [1] });
    const online = new ReadingRepository("offline", cache, async () => {
      throw new ApiError(status, "rejected");
    });
    await expect(online.sync(doc.id)).rejects.toMatchObject({ status });
    const saved = await online.open(doc.id);
    expect(saved.record.document).toEqual(doc);
    expect(saved.record.progress.bookmarks).toEqual([1]);
    expect(await (await online.audio(doc.id))?.text()).toBe("recording");
  },
);

it("rejects an account switch during response decoding", async () => {
  const cache = new Cache();
  api.setToken("dev:first");
  const repo = new ReadingRepository(readingAccountScope(), cache);
  const response = Response.json({});
  vi.spyOn(response, "json").mockImplementation(async () => {
    api.setToken("dev:second");
    return { document: doc };
  });
  const request = vi.spyOn(api, "fetchRaw").mockResolvedValue(response);
  try {
    await expect(repo.open(doc.id)).rejects.toMatchObject({ status: 401 });
    expect(cache.values.size).toBe(0);
  } finally {
    request.mockRestore();
  }
});

it("rejects a Drive upload completed after audio replacement", async () => {
  api.setToken("dev:upload");
  const repo = new ReadingRepository(readingAccountScope(), new Cache());
  await repo.setAudio(doc.id, new Blob(["A"]));
  vi.spyOn(settings, "getAudioSync").mockReturnValue({
    ...settings.getAudioSync(),
    enabled: true,
    vaultFolderId: "folder",
  });
  vi.spyOn(drive, "listSaviFiles").mockResolvedValue([]);
  vi.spyOn(drive, "resumableCreate").mockImplementation(async () => {
    await repo.setAudio(doc.id, new Blob(["B"]));
    return { id: "drive-A", name: "audio" };
  });
  try {
    await expect(
      uploadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: emptyReadingProgress(),
      }),
    ).rejects.toThrow("Audio was replaced");
    expect(await (await repo.audio(doc.id))?.text()).toBe("B");
  } finally {
    vi.restoreAllMocks();
  }
});

it("rejects oversized converted alignments", async () => {
  const sentence = {
    text: "a".repeat(4000),
    start: 1000,
    end: 5000,
    words: Array.from({ length: 4000 }, (_, i) => ({
      text: "a",
      start: 1000 + i,
      end: 1001 + i,
    })),
  };
  const raw = JSON.stringify({ sentences: Array(100).fill(sentence) });
  expect(raw.length).toBeLessThan(16 * 1024 * 1024);
  const book = parseReadingImport("test.json", raw, "ja");
  const cache = new Cache();
  const repo = new ReadingRepository("fixture", cache, server().request);
  await expect(repo.add(book, new Blob(["audio"]))).rejects.toThrow(
    "Converted reading exceeds",
  );
  expect(cache.values.size).toBe(0);
}, 30000);

it("checkpoints audio locally until a sync boundary", async () => {
  const cache = new Cache();
  const s = server();
  const repo = new ReadingRepository("local", cache, s.request);
  const original = await repo.add(doc);
  const baseline = { current: original.record.progress };
  s.calls.length = 0;
  for (const audioMs of [3000, 6000, 9000]) {
    await repo.save(
      doc.id,
      { ...baseline.current, audioMs },
      baseline,
      "checkpoint",
    );
  }
  expect(s.calls).toEqual([]);
  const reopened = new ReadingRepository("local", cache, s.request);
  expect((await reopened.open(doc.id)).record.progress.audioMs).toBe(9000);
  await reopened.syncAll();
  expect(s.calls).toHaveLength(1);
  expect(s.remote?.progress.audioMs).toBe(9000);
});

it("retains the cached document on a compact progress reply", async () => {
  const cache = new Cache();
  const s = server();
  const repo = new ReadingRepository(
    "local",
    cache,
    async <T>(path: string, method: string, body: unknown) => {
      const saved = await s.request<ReadingRecord>(path, method, body);
      if (method !== "PUT") return saved as T;
      const { progress, updatedAtMs, version } = saved;
      return { progress, updatedAtMs, version } as T;
    },
  );
  const original = await repo.add(doc);
  const saved = await repo.save(doc.id, {
    ...original.record.progress,
    audioMs: 4821,
    bookmarks: [1],
  });
  expect(saved.record.document).toEqual(doc);
  expect(saved.record.progress.bookmarks).toEqual([1]);
  expect(saved.record.progress.audioMs).toBe(4821);
});

it.each([false, true])(
  "persists checkpoints while a PUT is blocked (lost reply %s)",
  async (lost) => {
    const cache = new Cache();
    const s = server();
    let notify!: () => void;
    let release!: () => void;
    const started = new Promise<void>((done) => (notify = done));
    const pending = new Promise<void>((done) => (release = done));
    const repo = new ReadingRepository(
      "slow",
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        const result = await s.request<T>(path, method, body);
        if (method === "PUT" && s.remote?.progress.audioMs === 1000) {
          notify();
          await pending;
          if (lost) throw new ApiError(0, "offline");
        }
        return result;
      },
    );
    const baseline = { current: (await repo.add(doc)).record.progress };
    const syncing = repo.save(
      doc.id,
      {
        ...baseline.current,
        audioMs: 1000,
      },
      baseline,
    );
    await started;
    const newer = { ...baseline.current, audioMs: 5000, bookmarks: [1] };
    const reopened = new ReadingRepository("slow", cache, s.request);
    try {
      const checkpoint = repo.save(doc.id, newer, baseline, "checkpoint");
      await vi.waitFor(() => expect(baseline.current).toEqual(newer));
      await checkpoint;
      expect((await reopened.open(doc.id)).record.progress).toEqual(newer);
    } finally {
      release();
      await syncing;
    }
    expect((await reopened.open(doc.id)).pending).toBe(true);
    await reopened.syncAll();
    expect(s.remote?.progress).toEqual(newer);
    expect((await reopened.open(doc.id)).pending).toBe(false);
  },
);

it("never restores audio from Drive after switching accounts", async () => {
  api.setToken("dev:before");
  const repo = new ReadingRepository(readingAccountScope(), new Cache());
  vi.spyOn(settings, "getAudioSync").mockReturnValue({
    ...settings.getAudioSync(),
    enabled: true,
  });
  const get = vi.spyOn(drive, "getMedia").mockResolvedValue(Response.json({}));
  vi.spyOn(repo, "audio").mockImplementation(async () => {
    api.setToken("dev:after");
    return undefined;
  });
  try {
    await expect(
      loadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: { ...emptyReadingProgress(), audioFileId: "old" },
      }),
    ).rejects.toThrow("Account changed");
    expect(get).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it("honors Drive opt-out while resolving a recording", async () => {
  api.setToken("dev:device");
  const repo = new ReadingRepository(readingAccountScope(), new Cache());
  await repo.setAudio(doc.id, new Blob(["recording"]));
  const prefs = {
    ...settings.getAudioSync(),
    enabled: true,
    vaultFolderId: "F",
  };
  const sync = vi.spyOn(settings, "getAudioSync").mockReturnValue(prefs);
  vi.spyOn(drive, "listSaviFiles").mockImplementation(async () => {
    sync.mockReturnValue({ ...prefs, enabled: false });
    return [];
  });
  const upload = vi
    .spyOn(drive, "resumableCreate")
    .mockRejectedValue(Error("upload started"));
  try {
    await expect(
      uploadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: emptyReadingProgress(),
      }),
    ).rejects.toThrow("Audio sync changed");
    expect(upload).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it(
  "moves legacy IndexedDB audio into verified native storage before " +
    "deleting it",
  async () => {
    const cache = new Cache();
    const key = "account:durable:audio:" + doc.id;
    await cache.put(key, {
      bytes: await new Blob(["legacy-audio"], {
        type: "audio/m4a",
      }).arrayBuffer(),
      type: "audio/m4a",
    });
    const files = new Map<string, Blob>();
    const storage: ReadingAudioStorage = {
      has: async (scope, id) => files.has(scope + id),
      read: async (scope, id) => files.get(scope + id),
      write: async (scope, id, audio) => {
        files.set(
          scope + id,
          audio instanceof Blob
            ? audio
            : new Blob([audio.bytes], { type: audio.type }),
        );
      },
      remove: async (scope, id) => {
        files.delete(scope + id);
      },
      source: async (scope, id) =>
        files.has(scope + id)
          ? {
              url: "capacitor://reading/" + id,
              type: files.get(scope + id)!.type,
            }
          : undefined,
    };
    const repository = new ReadingRepository(
      "durable",
      cache,
      async () => {
        throw new ApiError(0, "offline");
      },
      storage,
    );

    expect(await repository.audioSource(doc.id)).toEqual({
      url: "capacitor://reading/" + doc.id,
      type: "audio/m4a",
    });
    expect(await files.get("durable" + doc.id)!.text()).toBe("legacy-audio");
    expect(await cache.get(key)).toBeUndefined();
  },
);

it("keeps the legacy copy when durable audio verification fails", async () => {
  const cache = new Cache();
  const key = "account:durable-failure:audio:" + doc.id;
  await cache.put(key, {
    bytes: await new Blob(["legacy-audio"]).arrayBuffer(),
    type: "audio/m4a",
  });
  const storage: ReadingAudioStorage = {
    has: async () => false,
    read: async () => undefined,
    write: async () => {
      throw Error("disk full");
    },
    remove: async () => {},
    source: async () => undefined,
  };
  const repository = new ReadingRepository(
    "durable-failure",
    cache,
    async () => {
      throw new ApiError(0, "offline");
    },
    storage,
  );

  await expect(repository.audioSource(doc.id)).rejects.toThrow("disk full");
  expect(await cache.get(key)).toBeDefined();
});

it.each([false, true])(
  "honors opt-out during the Drive handshake (disabled: %s)",
  async (disable) => {
    api.setToken("dev:handshake");
    const repo = new ReadingRepository(readingAccountScope(), new Cache());
    await repo.setAudio(doc.id, new Blob(["fixture audio"]));
    const enabled = {
      ...settings.getAudioSync(),
      enabled: true,
      vaultFolderId: "fixture-folder",
    };
    const setting = vi.spyOn(settings, "getAudioSync").mockReturnValue(enabled);
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let finish!: (response: Response) => void;
    const session = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const put = vi.fn(() => Response.json({ id: "fixture-file" }));
    const client = new DriveClient({
      mintToken: async () => ({
        accessToken: "fixture",
        expiresAtMs: Date.now() + 3600_000,
      }),
      fetchFn: async (_, init) => {
        if (init?.method === "PUT") return put();
        start();
        return session;
      },
    });
    vi.spyOn(drive, "listSaviFiles").mockResolvedValue([]);
    vi.spyOn(drive, "resumableCreate").mockImplementation(
      client.resumableCreate.bind(client),
    );
    try {
      const result = uploadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: emptyReadingProgress(),
      });
      const assertion = disable
        ? expect(result).rejects.toThrow("Audio sync changed")
        : expect(result).resolves.toBe("fixture-file");
      await started;
      if (disable) setting.mockReturnValue({ ...enabled, enabled: false });
      finish(
        new Response(null, {
          headers: { location: "https://drive.invalid/session" },
        }),
      );
      await assertion;
      expect(put).toHaveBeenCalledTimes(disable ? 0 : 1);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each([4999, 5000])(
  "keeps sync working at the bookmark limit (%s)",
  async (count) => {
    const cache = new Cache();
    const s = server();
    const repo = new ReadingRepository("bookmark-fixture", cache, s.request);
    const longBook = {
      ...doc,
      sentences: Array.from({ length: 5001 }, () => ({ text: "猫。" })),
    };
    await repo.add(longBook);
    const initial = {
      ...emptyReadingProgress(),
      bookmarks: Array.from({ length: count }, (_, i) => i),
    };
    await repo.save(doc.id, initial);
    s.calls.length = 0;
    const attempt = repo.save(doc.id, {
      ...initial,
      bookmarks: [...initial.bookmarks, count],
    });
    if (count === 5000) {
      await expect(attempt).rejects.toThrow("5,000 bookmarks");
      expect(s.calls).toEqual([]);
    } else await expect(attempt).resolves.toMatchObject({ pending: false });
    const after = await repo.open(doc.id);
    expect(after.record.progress.bookmarks).toHaveLength(5000);
    await repo.save(doc.id, { ...after.record.progress, audioMs: 6750 });
    expect(s.remote?.progress.audioMs).toBe(6750);
    expect(s.remote?.progress.bookmarks).toHaveLength(5000);
  },
);

it("lists only books with saved text during an outage", async () => {
  const cache = new Cache();
  let offline = false;
  const local: ReadingRecord = {
    document: doc,
    progress: emptyReadingProgress(),
    version: 1,
    updatedAtMs: 1,
  };
  const other = {
    ...local,
    document: { ...doc, id: "22222222-2222-4222-8222-222222222222" },
  };
  const repo = new ReadingRepository(
    "offline-index",
    cache,
    async <T>(path: string) => {
      if (offline) throw new ApiError(0, "offline");
      return (
        path ? local : { books: [readingSummary(local), readingSummary(other)] }
      ) as T;
    },
  );
  expect((await repo.list()).books).toHaveLength(2);
  await repo.open(doc.id);
  offline = true;
  const shelf = await repo.list();
  expect(shelf.books.map(({ id }) => id)).toEqual([doc.id]);
  expect(shelf.onlineOnly?.map(({ id }) => id)).toEqual([other.document.id]);
  expect((await repo.open(doc.id)).record.document).toEqual(doc);
  offline = false;
  expect((await repo.list()).books).toHaveLength(2);
});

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
    await r.save(
      doc.id,
      { ...emptyReadingProgress(), audioMs: 100 },
      undefined,
      "checkpoint",
    );
    slow = true;
    const sync = r.sync(doc.id);
    await waiting;
    await r.save(
      doc.id,
      { ...emptyReadingProgress(), sentence: 1, audioMs: 200 },
      undefined,
      "checkpoint",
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
  await r.save(
    doc.id,
    { ...emptyReadingProgress(), sentence: 1 },
    undefined,
    "checkpoint",
  );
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

it("rebases local playback saved during a delayed cloud choice", async () => {
  const s = server();
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => (started = resolve));
  const delay = new Promise<void>((resolve) => (release = resolve));
  const repo = new ReadingRepository(
    "delayed-choice",
    new Cache(),
    async <T>(...args: Parameters<typeof s.request>) => {
      const result = await s.request<T>(...args);
      if (args[1] === "GET") {
        started();
        await delay;
      }
      return result;
    },
  );
  await repo.add(doc);
  await repo.save(
    doc.id,
    { ...emptyReadingProgress(), audioMs: 2 },
    undefined,
    "checkpoint",
  );
  s.remote!.version++;
  s.remote!.progress.audioMs = 5;
  s.remote!.progress.bookmarks = [0];
  const choice = repo.useCloudVersion(doc.id);
  await waiting;
  const progress = { ...emptyReadingProgress(), sentence: 1, audioMs: 9 };
  await repo.save(doc.id, progress, undefined, "checkpoint");
  const sync = repo.sync(doc.id);
  release();
  const expected = { ...progress, bookmarks: [0] };
  const resolved = await choice;
  await sync;
  expect(s.remote?.progress).toEqual(expected);
  expect(resolved.progress).toEqual(expected);

  // ReaderView may have a newer playhead still waiting for its debounce.
  const view = reconcileReadingProgress(
    resolved.progress,
    { ...emptyReadingProgress(), audioMs: 2 },
    { ...progress, audioMs: 12 },
  );
  await repo.save(doc.id, view, undefined, "checkpoint");
  expect((await repo.sync(doc.id)).pending).toBe(false);
  expect(s.remote?.progress).toEqual({ ...expected, audioMs: 12 });
});

it.each(["replace", "delete"])(
  "orders a blocked legacy migration before a later %s",
  async (operation) => {
    const cache = new Cache();
    const key = "account:durable:audio:" + doc.id;
    await cache.put(key, new Blob(["old"]));
    let start!: () => void, resume!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let current: Blob | undefined;
    const storage: ReadingAudioStorage = {
      has: async () => !!current,
      read: async () => current,
      write: async (_scope, _id, data) => {
        const blob = data instanceof Blob ? data : new Blob([data.bytes]);
        if ((await blob.text()) === "old") {
          start();
          await paused;
        }
        current = blob;
      },
      remove: async () => {
        current = undefined;
      },
      source: async () =>
        current ? { url: "file:///book", type: "audio/m4a" } : undefined,
    };
    const repo = new ReadingRepository("durable", cache, undefined, storage);
    const migration = repo.audioSource(doc.id);
    await started;
    const change =
      operation === "replace"
        ? repo.setAudio(doc.id, new Blob(["new"]))
        : repo.removeAudio(doc.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    resume();
    await Promise.all([migration, change]);
    expect(await (await repo.audio(doc.id))?.text()).toBe(
      operation === "replace" ? "new" : undefined,
    );
  },
);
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

it("removes only the selected account’s local audiobook", async () => {
  const disk = new Cache();
  const owner = new ReadingRepository("alice", disk, server().request);
  const other = new ReadingRepository("bob", disk, server().request);
  const file = { bytes: new ArrayBuffer(9), type: "audio/mpeg" };
  await owner.add(doc, file);
  await other.setAudio(doc.id, file);
  await owner.setAudio("second", file);
  await owner.removeLocalAudio(doc.id);
  expect(await owner.hasAudio(doc.id)).toBe(false);
  expect(await owner.hasAudio("second")).toBe(true);
  expect(await other.hasAudio(doc.id)).toBe(true);
  expect((await owner.open(doc.id)).record.document.title).toBe(doc.title);
});
