import { Cache, doc, server } from "./readingRepository.testFixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./instances";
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
  async function editBookmarks(revert = false) {
    api.setToken("dev:alice");
    const cloud = server();
    const cache = new Cache();
    const first = new ReadingRepository(undefined, cache, cloud.request);
    const second = new ReadingRepository(undefined, new Cache(), cloud.request);
    await first.add({
      ...doc,
      sentences: Array.from({ length: 6 }, (_, i) => ({ text: String(i) })),
    });
    await first.save(doc.id, { ...emptyReadingProgress(), bookmarks: [0, 1] });
    await second.open(doc.id);
    await first.save(doc.id, (p) => ({ ...p, bookmarks: [1, 4] }), true);
    const { record: local } = await first.save(
      doc.id,
      (p) => ({
        ...p,
        sentence: 3,
        bookmarks: revert ? [0, 1] : [1, 2],
      }),
      true,
    );
    await second.save(doc.id, (p) => ({
      ...p,
      sentence: 2,
      bookmarks: revert ? [1, 4] : [0, 3],
    }));
    const remote = await first.previewProgress(doc.id);
    return { cloud, cache, first, second, local, remote };
  }
  it.each(["cloud", "device"] as const)(
    "keeps independent bookmark edits after retrying a %s position choice",
    async (choice) => {
      const { cloud, cache, second, local, remote } = await editBookmarks();
      const interrupted = new ReadingRepository(
        undefined,
        cache,
        async <T>(path: string, method: string, body: unknown) => {
          if (method === "PUT") throw new ApiError(0, "offline");
          return cloud.request<T>(path, method, body);
        },
      );
      await expect(
        interrupted.resolvePlace(local, remote, choice),
      ).rejects.toThrow();
      const retry = new ReadingRepository(undefined, cache, cloud.request);
      for (let n = 0; n < 2; n++) {
        const result = await retry.resolvePlace(local, remote, choice);
        expect(result.progress.bookmarks).toEqual([2, 3]);
        expect(result.progress.sentence).toBe(choice === "cloud" ? 2 : 3);
      }
      expect(cloud.remote?.version).toBe(remote.version + 1);
      for (const repo of [retry, second])
        expect((await repo.open(doc.id)).record.progress.bookmarks).toEqual([
          2, 3,
        ]);
    },
  );
  it("keeps remote deletions when an offline edit was reversed", async () => {
    const { first, local, remote, cloud } = await editBookmarks(true);
    const result = await first.resolvePlace(local, remote, "cloud");
    expect(result.progress.bookmarks).toEqual([1, 4]);
    expect(cloud.remote?.version).toBe(remote.version);
  });
  it("rebases edits made while a choice is being committed", async () => {
    const { cloud, cache, first, local, remote } = await editBookmarks();
    const resolving = new ReadingRepository(
      undefined,
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        if (method === "PUT")
          await first.save(
            doc.id,
            (p) => ({
              ...p,
              audioMs: 999,
              bookmarks: [...p.bookmarks, 5],
            }),
            true,
          );
        return cloud.request<T>(path, method, body);
      },
    );
    await expect(
      resolving.resolvePlace(local, remote, "cloud"),
    ).rejects.toThrow();
    await first.syncAll();
    expect(cloud.remote?.progress).toMatchObject({
      bookmarks: [2, 3, 5],
      audioMs: 999,
      sentence: 2,
    });
  });
  it("rebases the latest checkpoint after a lost reply", async () => {
    const { cloud, cache, local, remote, first } = await editBookmarks();
    const interrupted = new ReadingRepository(
      undefined,
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        const result = await cloud.request<T>(path, method, body);
        if (method === "PUT") throw new ApiError(0, "offline");
        return result;
      },
    );
    await expect(
      interrupted.resolvePlace(local, remote, "cloud"),
    ).rejects.toThrow();
    await first.save(
      doc.id,
      (p) => ({ ...p, bookmarks: [...p.bookmarks, 5] }),
      true,
    );
    const restarted = new ReadingRepository(undefined, cache, cloud.request);
    await restarted.syncAll();
    await restarted.syncAll();
    expect(cloud.remote?.progress).toMatchObject({
      bookmarks: [2, 3, 5],
      sentence: 2,
    });
    expect(cloud.remote?.version).toBe(remote.version + 2);
  });
  it("preserves both bookmark sets in legacy pending caches", async () => {
    const { first, local, remote, cache } = await editBookmarks();
    const key = "account:" + first.scope + ":book:" + doc.id;
    await cache.put(key, { record: local, pending: true });
    const result = await first.resolvePlace(local, remote, "device");
    expect(result.progress.bookmarks).toEqual([0, 1, 2, 3]);
  });
  it("rejects a different transcript before preview", async () => {
    const { first, cloud } = await setup();
    cloud.remote!.document = structuredClone(doc);
    cloud.remote!.document.sentences[0].text = "Replacement";
    await expect(first.previewProgress(doc.id)).rejects.toThrow(/changed/);
  });
  it("rechecks both copies after an edit in another tab", async () => {
    const { first, local, remote, cloud } = await setup();
    const moved = { ...local.progress, audioMs: 8300 };
    await first.save(doc.id, moved, true);
    cloud.calls.length = 0;
    await expect(first.resolvePlace(local, remote, "device")).rejects.toThrow(
      /changed/,
    );
    const fresh = await first.comparePlaces(local.document);
    expect(fresh.local.progress).toEqual(moved);
    expect(fresh.remote).toEqual(remote);
    expect(cloud.calls.some((call) => call.startsWith("PUT"))).toBe(false);
    await first.resolvePlace(fresh.local, fresh.remote, "device");
    expect(cloud.remote?.progress.audioMs).toBe(8300);
  });
  it("repeats a cloud choice that needs no write", async () => {
    const { first, local, remote, cloud } = await setup();
    const clean = (
      await first.save(
        doc.id,
        {
          ...local.progress,
          bookmarks: [],
        },
        true,
      )
    ).record;
    cloud.calls.length = 0;
    await Promise.all(
      [1, 2].map(() => first.resolvePlace(clean, remote, "cloud")),
    );
    expect(cloud.calls.some((call) => call.startsWith("PUT"))).toBe(false);
    expect((await first.open(doc.id)).record).toEqual(remote);
  });
  it("keeps the chosen recording and its offset together", async () => {
    const { first, second, local, remote } = await setup();
    const a = await first.save(
      doc.id,
      {
        ...local.progress,
        audioFileId: "audio-a",
      },
      true,
    );
    const b = await second.save(doc.id, {
      ...remote.progress,
      audioFileId: "audio-b",
    });
    await first.resolvePlace(a.record, b.record, "device");
    expect((await second.open(doc.id)).record.progress).toMatchObject({
      audioMs: 4400,
      audioFileId: "audio-a",
    });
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
  it("rejects a write racing the final revision check", async () => {
    const { cache, cloud, local, remote } = await setup();
    const racing = new ReadingRepository(
      undefined,
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        if (method === "PUT") {
          await cloud.request(path, method, {
            expectedVersion: remote.version,
            progress: { ...remote.progress, audioMs: 7300 },
          });
        }
        return cloud.request<T>(path, method, body);
      },
    );
    await expect(
      racing.resolvePlace(local, remote, "device"),
    ).rejects.toMatchObject({ status: 409 });
    const refreshed = await racing.comparePlaces(doc);
    expect(refreshed.local).toEqual(local);
    expect(refreshed.remote.progress.audioMs).toBe(7300);
    expect(refreshed.remote.version).toBe(remote.version + 1);
  });
  it("drops an in-flight comparison on account change", async () => {
    const { cache, cloud } = await setup();
    const switching = new ReadingRepository(
      undefined,
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        const result = await cloud.request<T>(path, method, body);
        api.setToken("dev:bob");
        return result;
      },
    );
    await expect(switching.comparePlaces(doc)).rejects.toThrow(/Account/);
  });
  it.each(["cloud", "device"] as const)(
    "background sync preserves the %s choice after a lost reply",
    async (choice) => {
      const { cache, cloud, local, remote, second } = await setup();
      const offline = new ReadingRepository(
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
        offline.resolvePlace(local, remote, choice),
      ).rejects.toThrow();
      const restarted = new ReadingRepository(undefined, cache, cloud.request);
      await restarted.syncAll();
      const expected = {
        ...(choice === "cloud" ? remote : local).progress,
        bookmarks: [0, 1],
      };
      expect((await second.open(doc.id)).record.progress).toEqual(expected);
      expect((await restarted.open(doc.id)).record.progress).toEqual(expected);
      expect(await restarted.pendingChanges()).toHaveLength(0);
      expect(cloud.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(1);
    },
  );
  it("keeps both copies when a choice never reached the server", async () => {
    const { cache, cloud, local, remote, first } = await setup();
    const interrupted = new ReadingRepository(
      undefined,
      cache,
      async <T>(path: string, method: string, body: unknown) => {
        if (method === "PUT") throw new ApiError(503, "unavailable");
        return cloud.request<T>(path, method, body);
      },
    );
    cloud.calls.length = 0;
    await expect(
      interrupted.resolvePlace(local, remote, "cloud"),
    ).rejects.toThrow();
    await expect(first.syncAll()).rejects.toThrow(/another device/);
    expect(cloud.remote).toEqual(remote);
    expect((await first.open(doc.id)).record).toEqual(local);
    expect(await first.pendingChanges()).toHaveLength(1);
    expect(cloud.calls.some((c) => c.startsWith("PUT"))).toBe(false);
    const selected = await first.resolvePlace(local, remote, "cloud");
    expect(selected.progress.bookmarks).toEqual([0, 1]);
    expect(selected.progress.audioMs).toBe(remote.progress.audioMs);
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
