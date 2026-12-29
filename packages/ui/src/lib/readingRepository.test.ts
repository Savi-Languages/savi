import {
  Cache,
  doc,
  server,
  type Request,
} from "./readingRepository.testFixtures";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { ReadingRepository } from "./readingRepository";
import {
  emptyReadingProgress,
  parseReadingImport,
  type ReadingRecord,
} from "./reading";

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
