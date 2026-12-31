import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  files: new Map<string, string>(),
  download: vi.fn(),
  stat: vi.fn(),
  removeError: null as Error | null,
  owner: "alice",
  preferences: new Map<string, string>(),
}));
vi.mock("@savi/ui", () => ({
  api: {
    get token() {
      return m.owner;
    },
  },
  drive: { accessToken: async () => "fixture-only" },
}));
vi.mock("../../../packages/ui/src/lib/accountSubject", () => ({
  accountSubject: (token: string) => token,
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { convertFileSrc: (s: string) => s },
  registerPlugin: () => ({
    inspectFile: async ({ url }: { url: string }) => ({
      bytes: m.files.get(url.replace("file:///", ""))?.length ?? 0,
      md5:
        m.files.get(url.replace("file:///", "")) === "new recording"
          ? "b".repeat(32)
          : "a".repeat(32),
    }),
  }),
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    remove: async ({ key }: { key: string }) => {
      m.preferences.delete(key);
    },
    get: async ({ key }: { key: string }) => ({
      value: m.preferences.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      m.preferences.set(key, value);
    },
  },
}));
vi.mock("@capacitor/file-transfer", () => ({
  FileTransfer: { downloadFile: (...args: unknown[]) => m.download(...args) },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE", Data: "DATA" },
  Encoding: { UTF8: "utf8" },
  Filesystem: {
    getUri: async ({
      path,
      directory,
    }: {
      path: string;
      directory: string;
    }) => ({ uri: "file:///" + directory + "/" + path }),
    stat: async ({ path, directory }: { path: string; directory: string }) => {
      m.stat(path);
      const key = directory + "/" + path;
      if (!m.files.has(key))
        throw Object.assign(Error("missing"), { code: "OS-PLUG-FILE-0008" });
      return { size: m.files.get(key)!.length };
    },
    rmdir: async ({ path, directory }: { path: string; directory: string }) => {
      if (m.removeError) throw m.removeError;
      for (const key of m.files.keys())
        if (key.startsWith(directory + "/" + path + "/")) m.files.delete(key);
    },
    mkdir: async () => {},
    rename: async ({
      from,
      to,
      directory,
    }: {
      from: string;
      to: string;
      directory: string;
    }) => {
      m.files.set(directory + "/" + to, m.files.get(directory + "/" + from)!);
      m.files.delete(directory + "/" + from);
    },
    deleteFile: async ({
      path,
      directory,
    }: {
      path: string;
      directory: string;
    }) => {
      m.files.delete(directory + "/" + path);
    },
    readFile: async ({ path }: { path: string }) => ({
      data: m.files.get(path.replace("file:///", "")),
    }),
  },
}));
import { mobileAudio, mobileDownloads, libraryCache } from "./mediaCache";
import { episodeFiles, pathFor } from "./media/storage";
import { preserveDriveEpisodes } from "@ui/lib/episodeDownloads";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
const ep = {
  id: "ep",
  lang: "ja",
  source: "drive",
  drive: {
    captureId: "capture-ep",
    episodeId: "ep",
    title: "Saved episode",
    lang: "ja",
    audioFileId: "audio",
    audioRevision: "v1",
    sidecarFileId: "sidecar",
    sidecarRevision: "s1",
  },
} as LibraryEpisode;
beforeEach(() => {
  m.files.clear();
  m.stat.mockReset();
  m.preferences.clear();
  m.removeError = null;
  m.owner = "alice";
  m.download
    .mockReset()
    .mockImplementation(async ({ path }: { path: string }) =>
      m.files.set(
        path.replace("file:///", ""),
        path.endsWith(".json.partial")
          ? JSON.stringify({ lines: [] })
          : "valid recording",
      ),
    );
});
it(
  "refreshes a changed Drive recording " + "even when its file ID is unchanged",
  async () => {
    const first = await mobileAudio(ep);
    const cached = await mobileAudio(ep);
    expect(cached.url).toBe(first.url);
    expect(m.download).toHaveBeenCalledTimes(1);
    const updated = await mobileAudio({
      ...ep,
      drive: { ...ep.drive!, audioRevision: "v2" },
    });
    expect(updated.url).not.toBe(first.url);
    expect(m.download).toHaveBeenCalledTimes(2);
  },
);
it("does not reuse another account media", async () => {
  const a = await mobileAudio(ep);
  m.owner = "bob";
  const b = await mobileAudio(ep);
  expect(a.url).not.toBe(b.url);
  expect(m.download).toHaveBeenCalledTimes(2);
});

it(
  "pins both media files separately from the evictable playback cache and " +
    "removes the download",
  async () => {
    await mobileAudio(ep);
    expect(await mobileDownloads.has(ep)).toBe(false);
    await mobileDownloads.download(ep);
    expect(await mobileDownloads.has(ep)).toBe(true);
    expect((await mobileAudio(ep)).url).toContain("/DATA/");
    await mobileDownloads.remove(ep);
    expect(await mobileDownloads.has(ep)).toBe(false);
    expect(m.files.size).toBe(0);
  },
);
it(
  "rejects and cleans a download if " + "the account changes during transfer",
  async () => {
    m.download.mockImplementation(async ({ path }: { path: string }) => {
      m.files.set(path.replace("file:///", ""), "audio");
      m.owner = "bob";
    });
    await expect(mobileDownloads.download(ep)).rejects.toThrow(
      "Account changed",
    );
    expect(m.files.size).toBe(0);
  },
);

it("removing a download also removes its older revisions", async () => {
  await mobileDownloads.download(ep);
  const updated = { ...ep, drive: { ...ep.drive!, audioRevision: "v2" } };
  await mobileDownloads.download(updated);
  await mobileDownloads.remove(updated);
  expect(m.files.size).toBe(0);
});

it(
  "reports a failed removal instead " + "of displaying a false success",
  async () => {
    await mobileDownloads.download(ep);
    m.removeError = Error("disk unavailable");
    await expect(mobileDownloads.remove(ep)).rejects.toThrow(
      "disk unavailable",
    );
    expect(await mobileDownloads.has(ep)).toBe(true);
  },
);

it(
  "keeps a durable list without a Drive " + "token or the last online cache",
  async () => {
    await mobileDownloads.download(ep);
    await libraryCache.write([], "alice");
    m.download.mockRejectedValue(Error("disconnected"));
    expect(await mobileDownloads.list()).toEqual([ep.drive]);
    expect((await mobileAudio(ep)).url).toContain("/DATA/");
    m.owner = "bob";
    expect(await mobileDownloads.list()).toEqual([]);
    m.owner = "alice";
    expect(await mobileDownloads.list()).toEqual([ep.drive]);
  },
);
it(
  "migrates existing pinned files from " + "this account's old library cache",
  async () => {
    await mobileDownloads.download(ep);
    m.preferences.clear(); // pre-index installation, files remain
    await libraryCache.write([ep.drive!], "alice");
    expect(await mobileDownloads.list()).toEqual([ep.drive]);
    await libraryCache.write([], "alice");
    expect(await mobileDownloads.list()).toEqual([ep.drive]);
  },
);
it("does not publish a partial download", async () => {
  m.download
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error("network"));
  await expect(mobileDownloads.download(ep)).rejects.toThrow();
  expect(await mobileDownloads.list()).toEqual([]);
});
it(
  "does not lose simultaneous downloads " + "or resurrect a removed download",
  async () => {
    const other = {
      ...ep,
      id: "other",
      drive: {
        ...ep.drive!,
        captureId: "other",
        episodeId: "other",
        audioFileId: "other-a",
        sidecarFileId: "other-s",
      },
    };
    await Promise.all([
      mobileDownloads.download(ep),
      mobileDownloads.download(other),
    ]);
    expect(await mobileDownloads.list()).toHaveLength(2);
    await Promise.all([
      mobileDownloads.download(ep),
      mobileDownloads.remove(ep),
    ]);
    expect(await mobileDownloads.list()).toEqual([other.drive]);
  },
);
it(
  "hides a truncated saved recording " + "without discarding its index",
  async () => {
    await mobileDownloads.download(ep);
    const key = [...m.files.keys()].find((k) => k.endsWith(".m4a"))!;
    const original = m.files.get(key)!;
    m.files.set(key, "x");
    expect(await mobileDownloads.has(ep)).toBe(false);
    expect(await mobileDownloads.list()).toEqual([]);
    m.files.set(key, original);
    expect(await mobileDownloads.list()).toEqual([ep.drive]);
  },
);
it(
  "refuses a checksum mismatch " + "before publishing a saved episode",
  async () => {
    const corrupt = {
      ...ep,
      drive: { ...ep.drive!, audioRevision: "b".repeat(32) },
    };
    await expect(mobileDownloads.download(corrupt)).rejects.toThrow(
      /changed|match|integrity/i,
    );
    expect(await mobileDownloads.list()).toEqual([]);
    expect([...m.files.keys()].some((k) => k.endsWith(".partial"))).toBe(false);
  },
);
it(
  "preserves a synced recap alongside " + "its episode before disconnecting",
  async () => {
    const withRecap = {
      ...ep,
      drive: {
        ...ep.drive!,
        recapFileId: "recap",
        recapRevision: "a".repeat(32),
        audioRevision: "a".repeat(32),
        sidecarRevision: "a".repeat(32),
      },
    };
    await mobileDownloads.download(withRecap);
    expect(
      [...m.files.keys()].filter((k) => k.startsWith("DATA/")),
    ).toHaveLength(3);
    expect(await mobileDownloads.verify(withRecap)).toBe(true);
    m.download.mockRejectedValue(Error("disconnected"));
    const { savedOrCached } = await import("./mediaCache");
    expect(await savedOrCached("recap", ".m4a", "a".repeat(32))).toContain(
      "/DATA/",
    );
  },
);

it("never downloads a missing transcript during local search", async () => {
  await expect(mobileDownloads.savedSidecar(ep)).rejects.toThrow(/unavailable/);
  expect(m.download).not.toHaveBeenCalled();
  await mobileDownloads.download(ep);
  m.download.mockClear();
  expect((await mobileDownloads.savedSidecar(ep)).lines).toBeDefined();
  expect(m.download).not.toHaveBeenCalled();
});

it(
  "does not publish a recording whose " + "verified sidecar cannot be read",
  async () => {
    m.download.mockImplementation(async ({ path }: { path: string }) =>
      m.files.set(path.replace("file:///", ""), "not a transcript"),
    );
    await expect(mobileDownloads.download(ep)).rejects.toThrow();
    expect(await mobileDownloads.has(ep)).toBe(false);
    expect(await mobileDownloads.list()).toEqual([]);
  },
);

it("keeps pinned Reading audio when a later transfer fails", async () => {
  const original = {
    ...ep.drive!,
    audioRevision: "a".repeat(32),
    sidecarRevision: "a".repeat(32),
  };
  const pinned = { ...ep, drive: original };
  await mobileDownloads.download(pinned);
  const updated = { ...original, audioRevision: "b".repeat(32) };
  m.download.mockImplementationOnce(async ({ path }: { path: string }) =>
    m.files.set(path.replace("file:///", ""), "new recording"),
  );
  const other = { ...original, captureId: "other", audioFileId: "other" };
  const disconnect = vi.fn();
  await expect(
    preserveDriveEpisodes(
      [updated, other],
      mobileDownloads,
      disconnect,
      ({ done }) => {
        if (done === 1) m.download.mockRejectedValue(Error("offline"));
      },
    ),
  ).rejects.toThrow("offline");
  expect(disconnect).not.toHaveBeenCalled();
  expect(await mobileDownloads.list()).toEqual([original]);
  expect(await mobileDownloads.verify(pinned)).toBe(true);

  let cancelled = false;
  await expect(
    preserveDriveEpisodes(
      [updated],
      mobileDownloads,
      disconnect,
      ({ done }) => (cancelled = done === 1),
      () => {
        if (cancelled) throw Error("cancelled");
      },
    ),
  ).rejects.toThrow("cancelled");
  expect(await mobileDownloads.list()).toEqual([original]);
  expect(disconnect).not.toHaveBeenCalled();

  disconnect.mockImplementation(async () => {
    expect(await mobileDownloads.list()).toEqual([updated]);
  });
  await preserveDriveEpisodes([updated], mobileDownloads, disconnect, () => {});
  expect(disconnect).toHaveBeenCalledOnce();
});
it(
  "checks only the selected download or " +
    "the current page of an old library",
  async () => {
    await mobileDownloads.download(ep);
    m.preferences.clear();
    const latest = { ...ep.drive!, createdAtMs: 1000 };
    const old = Array.from({ length: 150 }, (_, i) => ({
      ...latest,
      captureId: "old-" + i,
      episodeId: "old-" + i,
      audioFileId: "missing-" + i,
      createdAtMs: 900 - i,
    }));
    await libraryCache.write([old[0], latest, ...old.slice(1)], "alice");
    m.stat.mockClear();
    const first = await mobileDownloads.recent("ja", 1);
    expect(first.episodes).toEqual([latest]);
    expect(first.next).toEqual({
      createdAtMs: 1000,
      captureId: latest.captureId,
    });
    expect(m.stat).toHaveBeenCalledTimes(2);
    expect(m.preferences.size).toBe(1);
    m.stat.mockClear();
    const second = await mobileDownloads.recent("ja", 2, first.next);
    expect(second.episodes).toEqual([]);
    expect(second.next?.captureId).toBe("old-1");
    expect(m.stat).toHaveBeenCalledTimes(2);
    m.stat.mockClear();
    const found = await mobileDownloads.find(
      (e) => e.captureId === latest.captureId,
    );
    expect(found?.drive).toEqual(latest);
    expect(m.stat).toHaveBeenCalledTimes(2);
    expect(m.download).toHaveBeenCalledTimes(2);
  },
);

it(
  "keeps local episode pages stable " + "when a newer download arrives",
  async () => {
    const make = (id: string, createdAtMs: number) => ({
      ...ep,
      drive: {
        ...ep.drive!,
        captureId: id,
        episodeId: id,
        createdAtMs,
        audioFileId: id + "-audio",
        sidecarFileId: id + "-sidecar",
      },
    });
    await mobileDownloads.download(make("c", 1));
    await mobileDownloads.download(make("b", 2));
    await mobileDownloads.download(make("a", 2));
    const first = await mobileDownloads.recent("ja", 1);
    expect(first.episodes[0].captureId).toBe("a");
    await mobileDownloads.download(make("new", 3));
    const tail = await mobileDownloads.recent("ja", 3, first.next);
    expect(tail.episodes.map((e) => e.captureId)).toEqual(["b", "c"]);
    expect(tail.next).toBeUndefined();
  },
);

it("pins a complete pair across an interrupted refresh and retry", async () => {
  const { mobileSidecar } = await import("./mediaCache");
  const saved = { ...ep, playback: "saved" as const };
  const next = {
    ...saved,
    drive: { ...ep.drive!, audioRevision: "v2", sidecarRevision: "s2" },
  };
  await mobileDownloads.download(ep);
  const first = await mobileAudio(saved);
  const normal = m.download.getMockImplementation()!;
  m.download.mockImplementationOnce(normal).mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(next)).rejects.toThrow();
  m.download.mockClear();
  await expect(mobileAudio(next)).rejects.toThrow(/unavailable/);
  await expect(mobileSidecar(next)).rejects.toThrow(/unavailable/);
  expect((await mobileAudio(saved)).url).toBe(first.url);
  expect((await mobileSidecar(saved)).lines).toEqual([]);
  expect(m.download).not.toHaveBeenCalled();
  await mobileDownloads.download(next);
  expect((await mobileAudio(next)).url).not.toBe(first.url);
  await expect(mobileAudio(saved)).rejects.toThrow(/unavailable/);
  const live = { ...next, playback: "drive" as const };
  expect((await mobileAudio(live)).url).toContain("/CACHE/");
  expect((await mobileSidecar(live)).lines).toEqual([]);
});

it("plays the committed copy during a slow replacement", async () => {
  const saved = { ...ep, playback: "saved" as const };
  await mobileDownloads.download(ep);
  const old = await mobileAudio(saved);
  const normal = m.download.getMockImplementation()!;
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const begin = new Promise<void>((resolve) => {
    started = resolve;
  });
  m.download.mockImplementationOnce(async (...args) => {
    started();
    await gate;
    return normal(...args);
  });
  const refresh = mobileDownloads.download({
    ...ep,
    drive: { ...ep.drive!, audioRevision: "v2" },
  });
  await begin;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = await Promise.race([
      Promise.all([mobileAudio(saved), mobileDownloads.savedSidecar(saved)]),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2000);
      }),
    ]);
    expect(ready?.[0]).toEqual(old);
    expect(ready?.[1].lines).toEqual([]);
  } finally {
    clearTimeout(timer);
    release();
    await refresh;
  }
  await expect(mobileAudio(saved)).rejects.toThrow(/unavailable/);
});

it("accounts for interrupted bytes and retires superseded files", async () => {
  const bytes = () =>
    [...m.files.values()].reduce((total, data) => total + data.length, 0);
  const update = (revision: string) => ({
    ...ep,
    drive: {
      ...ep.drive!,
      audioRevision: revision,
      sidecarRevision: revision,
    },
  });
  await mobileDownloads.download(ep);
  const normal = m.download.getMockImplementation()!;
  m.download.mockImplementationOnce(normal).mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(update("v2"))).rejects.toThrow();
  expect(m.files.size).toBe(3);
  expect(await mobileDownloads.storageBytes()).toBe(bytes());
  await mobileDownloads.download(update("v3"));
  expect(m.files.size).toBe(2);
  expect(await mobileDownloads.storageBytes()).toBe(bytes());
});

it("retries a malformed transcript with fresh bytes", async () => {
  const normal = m.download.getMockImplementation()!;
  m.download
    .mockImplementationOnce(normal)
    .mockImplementationOnce(async ({ path }: { path: string }) =>
      m.files.set(path.replace("file:///", ""), "{"),
    );
  await expect(mobileDownloads.download(ep)).rejects.toThrow();
  expect(await mobileDownloads.list()).toEqual([]);
  await mobileDownloads.download(ep);
  expect((await mobileDownloads.savedSidecar(ep)).lines).toEqual([]);
  expect(m.download).toHaveBeenCalledTimes(3);
});

it("keeps the saved pair playable if an optional recap is lost", async () => {
  const saved = {
    ...ep,
    playback: "saved" as const,
    drive: {
      ...ep.drive!,
      audioRevision: "a".repeat(32),
      sidecarRevision: "a".repeat(32),
      recapFileId: "recap",
      recapRevision: "a".repeat(32),
    },
  };
  await mobileDownloads.download(saved);
  const source = await mobileAudio(saved);
  const key = [...m.files.keys()].find(
    (k) => k.endsWith(".m4a") && !source.url.endsWith(k),
  )!;
  expect(m.files.delete(key)).toBe(true);
  m.download.mockClear();
  expect(await mobileDownloads.list()).toEqual([saved.drive]);
  expect(await mobileDownloads.has(saved)).toBe(true);
  expect((await mobileAudio(saved)).url).toBe(source.url);
  expect((await mobileDownloads.savedSidecar(saved)).lines).toEqual([]);
  await expect(mobileDownloads.verify(saved)).rejects.toThrow();
  expect(m.download).not.toHaveBeenCalled();
});

it("removes staged audio from an interrupted change of file ID", async () => {
  const other = {
    ...ep,
    drive: { ...ep.drive!, captureId: "other", sidecarFileId: "sidecar-2" },
  };
  await mobileDownloads.download(other);
  const usage = await mobileDownloads.storageBytes();
  await mobileDownloads.download(ep);
  const next = {
    ...ep,
    drive: { ...ep.drive!, audioFileId: "new-audio", sidecarRevision: "s2" },
  };
  const transfer = m.download.getMockImplementation()!;
  m.download.mockImplementationOnce(transfer).mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(next)).rejects.toThrow();
  expect(m.files.size).toBe(4);
  expect(await mobileDownloads.has(ep)).toBe(true);
  await mobileDownloads.remove(ep);
  expect(await mobileDownloads.storageBytes()).toBe(usage);
  expect(m.files.size).toBe(2);
  expect(await mobileDownloads.has(other)).toBe(true);
  await mobileDownloads.remove(other);
  expect(m.files.size).toBe(0);
});

it("keeps a different interrupted download ready for retry", async () => {
  await mobileDownloads.download(ep);
  const other = {
    ...ep,
    drive: {
      ...ep.drive!,
      captureId: "other",
      audioRevision: "v3",
      sidecarFileId: "other-sidecar",
    },
  };
  const transfer = m.download.getMockImplementation()!;
  m.download.mockImplementationOnce(transfer).mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(other)).rejects.toThrow();
  expect(m.files.size).toBe(3);
  await mobileDownloads.remove(ep);
  expect(m.files.size).toBe(1);
  expect(await mobileDownloads.storageBytes()).toBe("valid recording".length);
  m.download.mockClear();
  await mobileDownloads.download(other);
  expect(m.download).toHaveBeenCalledTimes(1);
  expect(await mobileDownloads.has(other)).toBe(true);
});

it("keeps other interrupted transfers after a save", async () => {
  const other = {
    ...ep,
    drive: {
      ...ep.drive!,
      captureId: "other",
      audioFileId: "other-audio",
      sidecarFileId: "other-sidecar",
    },
  };
  const transfer = m.download.getMockImplementation()!;
  m.download.mockImplementationOnce(transfer).mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(other)).rejects.toThrow();
  await mobileDownloads.download(ep);
  expect(m.files.size).toBe(3);
  m.download.mockClear();
  await mobileDownloads.download(other);
  expect(m.download).toHaveBeenCalledTimes(1);
  expect(await mobileDownloads.has(ep)).toBe(true);
  expect(await mobileDownloads.has(other)).toBe(true);
});

it("tracks separate retries that use the same unfinished pair", async () => {
  const shared = (captureId: string) => ({
    ...ep,
    drive: {
      ...ep.drive!,
      captureId,
      audioFileId: "shared-audio",
      sidecarFileId: "shared-sidecar",
    },
  });
  const transfer = m.download.getMockImplementation()!;
  m.download.mockImplementationOnce(transfer).mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(shared("A"))).rejects.toThrow();
  m.download.mockRejectedValueOnce(Error());
  await expect(mobileDownloads.download(shared("B"))).rejects.toThrow();
  await mobileDownloads.download(ep);
  await mobileDownloads.download({
    ...ep,
    drive: { ...ep.drive!, captureId: "A" },
  });
  m.download.mockClear();
  await mobileDownloads.download(shared("B"));
  expect(m.download).toHaveBeenCalledTimes(1);
  expect(await mobileDownloads.has(shared("B"))).toBe(true);
});

it("removes a saved pair referenced by an older transfer list", async () => {
  await mobileDownloads.download(ep);
  const key = await pathFor("saved-transfers-v1");
  m.preferences.set(key, JSON.stringify(episodeFiles(ep)));
  expect(await mobileDownloads.storageBytes()).toBeGreaterThan(0);
  await mobileDownloads.remove(ep);
  expect(m.files.size).toBe(0);
  expect(await mobileDownloads.storageBytes()).toBe(0);
  expect(m.preferences.has(key)).toBe(false);
});

it("keeps shared assets when removing only one recording", async () => {
  const other = {
    ...ep,
    drive: { ...ep.drive!, captureId: "other", sidecarFileId: "sidecar-2" },
  };
  await mobileDownloads.download(ep);
  await mobileDownloads.download(other);
  const bytes = () =>
    [...m.files.values()].reduce((sum, v) => sum + v.length, 0);
  const usage = await mobileDownloads.storageBytes();
  await mobileDownloads.remove(ep);
  expect(await mobileDownloads.has(other)).toBe(true);
  expect(await mobileDownloads.list()).toEqual([other.drive]);
  expect(await mobileDownloads.storageBytes()).toBe(bytes());
  expect(usage).toBeGreaterThan(bytes());
  expect(usage).toBe(bytes() + JSON.stringify({ lines: [] }).length);
  await mobileDownloads.remove(other);
  expect(m.files.size).toBe(0);
});

it("does not remove a refreshed copy from an older selection", async () => {
  const newer = {
    ...ep,
    drive: { ...ep.drive!, audioFileId: "audio-2", audioRevision: "v2" },
  };
  await mobileDownloads.download(ep);
  await mobileDownloads.download(newer);
  await expect(mobileDownloads.remove(ep)).rejects.toThrow(/changed/);
  expect(await mobileDownloads.has(newer)).toBe(true);
  expect(await mobileDownloads.list()).toEqual([newer.drive]);
  await mobileDownloads.remove(newer);
  expect(m.files.size).toBe(0);
});
