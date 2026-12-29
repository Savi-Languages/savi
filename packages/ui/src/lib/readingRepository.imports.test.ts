import {
  Cache,
  doc,
  server,
  type Request,
} from "./readingRepository.testFixtures";
import { expect, it, vi } from "vitest";
import { api } from "./instances";
import { readingAccountScope } from "./readingRepository";
import { ApiError } from "./api";
import { ReadingRepository } from "./readingRepository";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingDocument,
  type ReadingRecord,
} from "./reading";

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
