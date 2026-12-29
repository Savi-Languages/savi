import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import {
  emptyReadingProgress,
  type ReadingDocument,
  type ReadingRecord,
} from "./reading";
import { ApiError } from "./api";
import {
  ReadingRepository,
  readingAccountScope,
  type ReadingCache,
} from "./readingRepository";
import { editMarks, markWrites, mergeMarks, newMarks } from "./readingMarks";
import {
  loadTranscriptSync,
  resetTranscriptSync,
} from "./transcriptSyncSettings";
import type { SettingRow } from "./types";

const doc: ReadingDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  lang: "ja",
  title: "Private title",
  author: "Private author",
  sentences: Array.from({ length: 9 }, (_, i) => ({
    text: "Private line " + i,
  })),
  origin: "device-capture",
};
const source = {
  kind: "episode" as const,
  episodeId: "Secret episode",
  episodeKey: "Secret path/secret",
  captureId: null,
  showKey: "Secret show",
  showTitle: "Secret title",
  transcriptHash: "a".repeat(64),
  sidecarHash: "b".repeat(64),
  audioMd5: null,
  adapterVersion: 1,
  transcriptScope: "raw-track" as const,
  audioCoverage: "partial" as const,
};
function storage(): ReadingCache {
  const disk = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return structuredClone(disk.get(key)) as T;
    },
    async put(key, value) {
      disk.set(key, structuredClone(value));
    },
    async delete(key) {
      disk.delete(key);
    },
    async all<T>(prefix: string) {
      return [...disk]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => v as T);
    },
  };
}

let settings: Record<string, SettingRow>;
let offline = false;
const docs = vi.fn(async (): Promise<never> => {
  throw Error("Unexpected document request");
});
const device = (cache = storage()) =>
  new ReadingRepository(readingAccountScope(), cache, docs);
beforeEach(() => {
  api.setToken("dev:learner");
  resetTranscriptSync();
  offline = false;
  settings = {};
  vi.spyOn(api, "getSettings").mockImplementation(async () => {
    if (offline) throw Error("No network");
    return { settings: structuredClone(settings) };
  });
  vi.spyOn(api, "putSetting").mockImplementation(async (key, value, at) => {
    if (offline) throw Error("No network");
    if (key.includes(".") || key.length > 64 || typeof value !== "string")
      throw Error("Not a flat scalar setting");
    const old = settings[key];
    if (old && at < old.updatedAtMs) return old;
    return (settings[key] = {
      value: structuredClone(value),
      updatedAtMs: at,
      version: (old?.version ?? 0) + 1,
    });
  });
});
afterEach(() => {
  expect(docs).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  api.setToken("");
});

it("syncs and rewinds both ways without sending text", async () => {
  const phone = device(),
    web = device();
  const episode = { ...doc, origin: undefined, source };
  const other = {
    ...episode,
    id: "22222222-2222-4222-8222-222222222222",
    source: { ...source, showTitle: "Different name" },
  };
  await phone.add(episode);
  await web.add(other);
  expect(api.putSetting).not.toHaveBeenCalled();
  const first = {
    ...emptyReadingProgress(),
    sentence: 6,
    audioMs: 43210,
    bookmarks: [1, 6],
    audioFileId: "Secret audio",
  };
  await phone.save(episode.id, first);
  expect((await web.open(other.id)).record.progress).toMatchObject({
    sentence: 6,
    audioMs: 43210,
    bookmarks: [1, 6],
    audioFileId: null,
  });
  await web.save(other.id, {
    ...first,
    sentence: 2,
    audioMs: 10000,
    bookmarks: [1, 2],
  });
  const restored = await phone.open(episode.id);
  expect(restored.record.progress).toMatchObject({
    sentence: 2,
    audioMs: 10000,
    bookmarks: [1, 2],
    audioFileId: "Secret audio",
  });
  expect(restored.record.version).toBe(0);
  for (const [key, value] of vi.mocked(api.putSetting).mock.calls) {
    expect(key).toMatch(/^rd1_[a-f0-9]{32}_[a-f0-9]{16}_(p|\d+)$/);
    expect(value).toMatch(/^[0-9,\[\]-]+$/);
    expect(key.length).toBeLessThanOrEqual(64);
  }
});

it.each(["cloud", "device"] as const)(
  "compares two offline capture positions and persists the %s choice privately",
  async (choice) => {
    const disk = storage();
    const a = device(disk),
      b = device();
    await a.add(doc);
    await b.add(doc);
    const base = { ...emptyReadingProgress(), sentence: 1 };
    await a.save(doc.id, base);
    await b.open(doc.id);
    offline = true;
    await a.save(doc.id, {
      ...base,
      sentence: 3,
      audioMs: 1400,
      bookmarks: [2],
    });
    await b.save(doc.id, {
      ...base,
      sentence: 7,
      audioMs: 4800,
      bookmarks: [5],
    });
    offline = false;
    await b.syncAll();
    const restarted = device(disk);
    const before = structuredClone(settings);
    await expect(restarted.syncAll()).rejects.toThrow(/another device/);
    expect((await restarted.open(doc.id)).record.progress.sentence).toBe(3);
    const { local, remote } = await restarted.comparePlaces(doc);
    expect(local.progress).toMatchObject({ sentence: 3, audioMs: 1400 });
    expect(remote.progress).toMatchObject({ sentence: 7, audioMs: 4800 });
    expect(settings).toEqual(before);
    const resolved = await restarted.resolvePlace(local, remote, choice);
    expect(resolved.progress.sentence).toBe(choice === "device" ? 3 : 7);
    for (const reader of [b, device(disk)]) {
      expect((await reader.open(doc.id)).record.progress).toMatchObject({
        sentence: choice === "device" ? 3 : 7,
        audioMs: choice === "device" ? 1400 : 4800,
        bookmarks: [2, 5],
      });
    }
    expect(JSON.stringify(settings)).not.toContain("Private");
  },
);

it("preserves concurrent offline positions for comparison", async () => {
  const a = device(),
    b = device();
  await a.add(doc);
  await b.add(doc);
  await a.open(doc.id);
  await b.open(doc.id);
  const start = emptyReadingProgress();
  await a.save(doc.id, { ...start, sentence: 3 }, true);
  await b.save(doc.id, { ...start, sentence: 7 }, true);
  // Both preflight reads see the same revision before either PUT arrives.
  const read = vi.mocked(api.getSettings);
  read.mockResolvedValueOnce({ settings: {} });
  read.mockResolvedValueOnce({ settings: {} });
  await a.syncAll();
  await b.syncAll();
  const [left, right] = await Promise.all([a.open(doc.id), b.open(doc.id)]);
  expect(left.record.progress.sentence).toBe(3);
  expect(right.record.progress.sentence).toBe(7);
  const losing = left.roaming!.dirty.includes(-1) ? a : b;
  const pair = await losing.comparePlaces(doc);
  expect(pair.local.progress.sentence).not.toBe(pair.remote.progress.sentence);
  await losing.resolvePlace(pair.local, pair.remote, "device");
  for (const reader of [a, b])
    expect((await reader.open(doc.id)).record.progress.sentence).toBe(
      pair.local.progress.sentence,
    );
});

it("rechecks private positions and recovers a lost choice reply", async () => {
  const cache = storage(),
    a = device(cache),
    b = device();
  await a.add(doc);
  await b.add(doc);
  const start = { ...emptyReadingProgress(), sentence: 1 };
  await a.save(doc.id, start);
  await b.open(doc.id);
  await a.save(doc.id, { ...start, sentence: 3 }, true);
  await b.save(doc.id, { ...start, sentence: 5 });
  const pair = await a.comparePlaces(doc);
  await b.save(doc.id, { ...start, sentence: 6 });
  const writer = vi.mocked(api.putSetting);
  writer.mockClear();
  await expect(
    a.resolvePlace(pair.local, pair.remote, "cloud"),
  ).rejects.toThrow(/changed/);
  expect(writer).not.toHaveBeenCalled();
  const { local, remote } = await a.comparePlaces(doc);
  const deliver = writer.getMockImplementation()!;
  writer.mockImplementationOnce(async (...args) => {
    await deliver(...args);
    throw Error("Lost reply");
  });
  await expect(a.resolvePlace(local, remote, "cloud")).rejects.toThrow();
  const restarted = device(cache);
  await restarted.syncAll();
  expect((await restarted.open(doc.id)).record.progress.sentence).toBe(6);
  expect(writer).toHaveBeenCalledTimes(1);
});

it("avoids stale document writes after a synced capture choice", async () => {
  await loadTranscriptSync({
    getSettings: async () => ({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
  } as never);
  let server: ReadingRecord = {
    document: doc,
    version: 4,
    updatedAtMs: 1,
    progress: emptyReadingProgress(),
  };
  const request = async <T>(path: string, method: string, body: unknown) => {
    if (!path) return { capabilities: ["device-capture-reading-v1"] } as T;
    if (method === "PUT") {
      const change = body as {
        expectedVersion: number;
        progress: ReadingRecord["progress"];
      };
      if (server.version !== change.expectedVersion)
        throw new ApiError(409, "Changed on another device");
      server = {
        ...server,
        version: server.version + 1,
        progress: change.progress,
      };
    }
    return structuredClone(server) as T;
  };
  const copy = () => new ReadingRepository(undefined, storage(), request);
  const a = copy(),
    b = copy();
  await a.open(doc.id);
  await b.open(doc.id);
  await a.save(doc.id, { ...server.progress, sentence: 2 }, true);
  await b.save(doc.id, { ...server.progress, sentence: 7 });
  await expect(a.syncAll()).rejects.toThrow(/another device/);
  const { local, remote } = await a.comparePlaces(doc);
  await a.resolvePlace(local, remote, "device");
  for (const reader of [a, b]) {
    await reader.syncAll();
    expect((await reader.open(doc.id)).record.progress.sentence).toBe(2);
  }
});

it("keeps a removal and merges offline additions after restart", async () => {
  const disk = storage(),
    a = device(disk),
    b = device();
  await a.add(doc);
  await b.add(doc);
  const base = { ...emptyReadingProgress(), sentence: 4, bookmarks: [4] };
  await a.save(doc.id, base);
  await b.open(doc.id);
  offline = true;
  await a.save(doc.id, { ...base, bookmarks: [1, 4] });
  await b.save(doc.id, { ...base, bookmarks: [2], sentence: 7 });
  offline = false;
  await b.syncAll();
  const reopened = device(disk);
  await reopened.syncAll();
  for (const repo of [b, reopened]) {
    const result = await repo.open(doc.id);
    expect(result.record.progress).toMatchObject({
      sentence: 7,
      bookmarks: [1, 2],
    });
    expect(result.roaming?.dirty).toEqual([]);
  }
  const calls = vi.mocked(api.putSetting).mock.calls.length;
  await reopened.syncAll();
  expect(api.putSetting).toHaveBeenCalledTimes(calls);
});

it("migrates original times without uploading the book", async () => {
  const cache = storage(),
    repo = device(cache);
  const progress = { ...emptyReadingProgress(), sentence: 3, bookmarks: [2] };
  await cache.put("account:" + repo.scope + ":book:" + doc.id, {
    record: { document: doc, progress, version: 0, updatedAtMs: 4385 },
    pending: true,
  });
  await repo.syncAll();
  expect(Object.values(settings).map((row) => row.updatedAtMs)).toEqual([
    4385, 4385,
  ]);
  const other = device();
  await other.add(doc);
  expect((await other.open(doc.id)).record.progress).toMatchObject(progress);
});

it("never posts an old account's outbox under a new login", async () => {
  const repo = device();
  await repo.add(doc);
  await repo.save(doc.id, { ...emptyReadingProgress(), sentence: 4 }, true);
  api.setToken("dev:different");
  await repo.syncAll();
  await repo.sync(doc.id);
  expect(api.putSetting).not.toHaveBeenCalled();
});

it("retains a newer local checkpoint during a slow pull or push", async () => {
  const a = device(),
    b = device();
  await a.add(doc);
  await b.add(doc);
  const initial = { ...emptyReadingProgress(), sentence: 4 };
  await a.save(doc.id, initial);
  // A known common baseline isolates the in-flight checkpoint race from
  // an unreviewed edit on a different device.
  await b.open(doc.id);
  vi.mocked(api.getSettings).mockClear();
  let release!: () => void;
  const delay = () =>
    new Promise<void>((ok) => {
      release = ok;
    });
  const gate = delay();
  vi.mocked(api.getSettings).mockImplementationOnce(async () => {
    await gate;
    return { settings };
  });
  const reading = b.open(doc.id);
  await vi.waitFor(() => expect(api.getSettings).toHaveBeenCalled());
  await b.save(doc.id, { ...initial, sentence: 2 }, true);
  release();
  expect((await reading).record.progress.sentence).toBe(2);
  const second = delay();
  vi.mocked(api.putSetting).mockImplementationOnce(async (_key, value, at) => {
    await second;
    return { value, updatedAtMs: at, version: 1 };
  });
  const uploading = b.sync(doc.id);
  await vi.waitFor(() => expect(api.putSetting).toHaveBeenCalledTimes(2));
  await b.save(doc.id, { ...initial, sentence: 7 }, true);
  release();
  await uploading;
  await b.syncAll();
  expect((await a.open(doc.id)).record.progress.sentence).toBe(7);
});
it("does not assume a first offline edit has seen another writer", async () => {
  const a = device(),
    b = device();
  await a.add(doc);
  await b.add(doc);
  await a.save(doc.id, { ...emptyReadingProgress(), sentence: 2 });
  await b.save(doc.id, { ...emptyReadingProgress(), sentence: 7 }, true);
  await expect(b.syncAll()).rejects.toThrow(/another device/);
  const pair = await b.comparePlaces(doc);
  expect(pair.local.progress.sentence).toBe(7);
  expect(pair.remote.progress.sentence).toBe(2);
});

it("bounds all writes and ignores malformed or mismatched rows", async () => {
  const base = emptyReadingProgress();
  const state = editMarks(
    await newMarks(doc),
    base,
    {
      ...base,
      bookmarks: Array.from({ length: 5000 }, (_, i) => i * 2),
    },
    Date.now(),
  );
  const writes = markWrites(state);
  expect(writes.length).toBeGreaterThan(1);
  expect(writes.every((row) => JSON.stringify(row.value).length < 16384)).toBe(
    true,
  );
  const record = { document: doc, progress: base, version: 0, updatedAtMs: 0 };
  const other = await newMarks({ ...doc, lang: "fr" });
  const prefix = other.prefix + state.writer + "_";
  const bad = (value: unknown) => ({
    value: JSON.stringify(value),
    version: 1,
    updatedAtMs: 1,
  });
  const merged = mergeMarks(other, record, {
    [writes[0].key]: bad([[3, 10]]),
    [prefix + "p"]: bad([10, -1, 0, 0]),
    [prefix + "0"]: bad([[100, 10], [2, "test"], null]),
  });
  expect(merged.progress).toEqual(base);
});

it("updates the local shelf and respects declined jumps", async () => {
  const a = device();
  const list = vi.fn(async () => ({ books: [] }));
  const b = new ReadingRepository(
    readingAccountScope(),
    storage(),
    async <T>() => (await list()) as T,
  );
  await a.add(doc);
  await b.add({ ...doc, title: "Locally renamed" });
  await a.save(doc.id, {
    ...emptyReadingProgress(),
    sentence: 3,
    audioMs: 2500,
    bookmarks: [1, 3],
  });
  const shelf = await b.list();
  expect(shelf.books[0]).toMatchObject({
    title: "Locally renamed",
    progress: { sentence: 3, audioMs: 2500, bookmarks: [1, 3] },
  });
  expect(list).toHaveBeenCalledTimes(1);
  const busy = vi.fn(() => false);
  expect((await b.open(doc.id, busy)).record.progress.sentence).toBe(0);
  expect(busy).toHaveBeenCalledWith(expect.anything(), true);
  expect((await b.open(doc.id)).record.progress.sentence).toBe(3);
});

it("migrates started books and ignores unopened copies", async () => {
  const cache = storage(),
    a = device(cache),
    b = device();
  await cache.put("account:" + a.scope + ":book:" + doc.id, {
    record: {
      document: doc,
      progress: {
        ...emptyReadingProgress(),
        startedAtMs: 500,
        lastReadAtMs: 700,
      },
      version: 0,
      updatedAtMs: 900,
    },
    pending: true,
  });
  await a.syncAll();
  await b.add(doc);
  expect(api.putSetting).toHaveBeenCalledTimes(1);
  expect((await b.open(doc.id)).record.progress.lastReadAtMs).toBe(700);
  // Returning deliberately to passage one must reset a later checkpoint.
  await b.save(doc.id, { ...emptyReadingProgress(), sentence: 5 });
  await a.open(doc.id);
  await a.save(doc.id, emptyReadingProgress());
  expect((await b.open(doc.id)).record.progress.sentence).toBe(0);
});

it("never turns a corrupt cache into a text upload", async () => {
  const local = await newMarks(doc);
  expect(() =>
    markWrites({ ...local, writer: "Private title", dirty: [0] }),
  ).toThrow();
  expect(() =>
    markWrites({
      ...local,
      dirty: [0],
      marks: [[0, "Private line" as unknown as number]],
    }),
  ).toThrow();
});
