import { beforeEach, expect, it, vi } from "vitest";
import { emptyReadingProgress } from "@ui/lib/reading";
import type { CachedReading, ReadingCache } from "@ui/lib/readingRepository";
import { NativeEpisodeReadingStorage } from "./episodeReadingStorage";

const disk = vi.hoisted(() => new Map<string, string>());
const prefs = vi.hoisted(() => new Map<string, string>());
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    keys: async () => ({ keys: [...prefs.keys()] }),
    get: async ({ key }: { key: string }) => ({ value: prefs.get(key) }),
    set: async ({ key, value }: { key: string; value: string }) =>
      prefs.set(key, value),
    remove: async ({ key }: { key: string }) => prefs.delete(key),
  },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    writeFile: vi.fn(async ({ path, data }) => disk.set(path, data)),
    rename: async ({ from, to }: { from: string; to: string }) => {
      disk.set(to, disk.get(from)!);
      disk.delete(from);
    },
    readFile: async ({ path }: { path: string }) => ({ data: disk.get(path) }),
    deleteFile: async ({ path }: { path: string }) => disk.delete(path),
  },
}));
import { Filesystem } from "@capacitor/filesystem";

const id = "00000000-0000-5000-a000-000000000001";
function memory() {
  const rows = new Map<string, unknown>();
  const cache: ReadingCache = {
    get: async <T>(key: string) => rows.get(key) as T | undefined,
    put: async (key, value) => {
      rows.set(key, value);
    },
    keys: async (prefix) =>
      [...rows.keys()].filter((key) => key.startsWith(prefix)),
    all: async <T>(prefix: string) =>
      [...rows]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, row]) => row as T),
  };
  return cache;
}
function captured(): CachedReading {
  return {
    pending: true,
    record: {
      version: 0,
      updatedAtMs: 10,
      document: {
        id,
        title: "Episode 1",
        author: "",
        lang: "ja",
        sentences: [{ text: "一" }, { text: "二" }],
        source: {
          kind: "episode",
          episodeId: "1",
          episodeKey: "1",
          captureId: null,
          showKey: "show",
          showTitle: "Show",
          transcriptHash: "a".repeat(64),
          sidecarHash: "b".repeat(64),
          audioMd5: null,
          adapterVersion: 1,
          transcriptScope: "raw-track",
          audioCoverage: "none",
        },
      },
      progress: emptyReadingProgress(),
    },
  };
}
beforeEach(() => {
  disk.clear();
  prefs.clear();
  vi.clearAllMocks();
});

it("restores pending bookmark removals and their acknowledgement", async () => {
  const cache = memory();
  const key = "account:a:book:" + id;
  const book = captured();
  book.roaming = {
    prefix: "rd1_" + "d".repeat(32) + "_",
    writer: "a".repeat(16),
    clock: 1000,
    marks: [[1, -1000]],
    dirty: [0],
  };
  const store = new NativeEpisodeReadingStorage();
  await store.save("a", book);
  await new NativeEpisodeReadingStorage().restore("a", cache);
  expect(await cache.get(key)).toEqual(book);
  // No position, version or timestamp changed during acknowledgement.
  book.roaming.dirty = [];
  await store.save("a", book);
  await new NativeEpisodeReadingStorage().restore("a", cache);
  expect(await cache.get(key)).toEqual(book);
});

it(
  "migrates an existing episode, preserves its bookmarks " +
    "after WebView storage loss, and isolates accounts",
  async () => {
    const first = memory(),
      key = "account:a:book:" + id,
      book = captured();
    await first.put(key, book);
    const store = new NativeEpisodeReadingStorage();
    await store.restore("a", first);
    book.record.updatedAtMs++;
    book.record.progress = {
      ...book.record.progress,
      sentence: 1,
      audioMs: 950,
      bookmarks: [1],
    };
    await store.save("a", book);
    expect(Filesystem.writeFile).toHaveBeenCalledTimes(1);
    const empty = memory(),
      restarted = new NativeEpisodeReadingStorage();
    await restarted.restore("b", empty);
    expect(await empty.all("account:")).toEqual([]);
    await restarted.restore("a", empty);
    expect(await empty.get(key)).toEqual(book);
    await restarted.remove("a", id);
    const next = memory();
    await new NativeEpisodeReadingStorage().restore("a", next);
    expect(await next.get(key)).toBeUndefined();
  },
);

it(
  "recovers progress when the process stopped between " +
    "its native and IndexedDB writes",
  async () => {
    const cache = memory(),
      book = captured(),
      key = "account:a:book:" + id;
    await cache.put(key, structuredClone(book));
    book.record.progress.bookmarks = [1];
    await new NativeEpisodeReadingStorage().save("a", book);
    await new NativeEpisodeReadingStorage().restore("a", cache);
    expect(await cache.get(key)).toEqual(book);
  },
);

it(
  "keeps the acknowledged server revision when the " +
    "earlier device clock ran ahead",
  async () => {
    const cache = memory(),
      book = captured(),
      key = "account:a:book:" + id;
    const local = structuredClone(book);
    local.record.updatedAtMs += 10_000;
    await cache.put(key, local);
    book.record.version = 1;
    book.pending = false;
    await new NativeEpisodeReadingStorage().save("a", book);
    await new NativeEpisodeReadingStorage().restore("a", cache);
    expect(await cache.get(key)).toEqual(book);
  },
);
