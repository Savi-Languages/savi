import { Cache, doc, server } from "./readingRepository.testFixtures";
import { expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  ReadingRepository,
  reconcileReadingProgress,
} from "./readingRepository";
import { emptyReadingProgress, type ReadingRecord } from "./reading";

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
