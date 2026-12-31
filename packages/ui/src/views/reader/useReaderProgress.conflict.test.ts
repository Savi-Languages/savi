// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import type { SettingRow } from "../../lib/types";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import { api } from "../../lib/instances";
import { ReadingRepository } from "../../lib/readingRepository";
import { loadTranscriptSync } from "../../lib/transcriptSyncSettings";
import { Cache, doc, server } from "../../lib/readingRepository.testFixtures";
import { useReaderProgress } from "./useReaderProgress";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  api.setToken("");
});

async function reader() {
  api.setToken("dev:offline-reader");
  const cloud = server();
  const cache = new Cache();
  const repo = new ReadingRepository(undefined, cache, cloud.request);
  const original = await repo.add(doc);
  const position = { ...original.record.progress, sentence: 1, audioMs: 1200 };
  const saved = await repo.save(doc.id, position, true);
  const sync = vi.spyOn(repo, "sync");
  const options = {
    pending: true,
    initial: saved.record,
    repository: repo,
    controller: { current: null },
    scrollCheckpoint: { current: null },
    lastAudioSave: { current: position.audioMs },
    onCloudPosition: vi.fn(),
  };
  const mount = () => renderHook(() => useReaderProgress(options));
  return { cloud, repo, sync, mount, saved, cache };
}

const conflict = () => new ApiError(409, "Progress changed on another device.");

function privateLibrary() {
  vi.stubGlobal("crypto", webcrypto);
  api.setToken("dev:private-reader");
  const rows: Record<string, SettingRow> = {};
  const network = { offline: false };
  vi.spyOn(api, "getSettings").mockImplementation(async () => {
    if (network.offline) throw Error("Offline");
    return { settings: structuredClone(rows) };
  });
  vi.spyOn(api, "putSetting").mockImplementation(async (key, value, at) => {
    if (network.offline) throw Error("Offline");
    return (rows[key] = { value, updatedAtMs: at, version: 1 });
  });
  const request = vi.fn(async (): Promise<never> => {
    throw Error("Unexpected document request");
  });
  const repo = new ReadingRepository(undefined, new Cache(), request);
  const privateDoc = { ...doc, origin: "device-capture" as const };
  return { repo, request, network, rows, privateDoc };
}

it("keeps capture retries private until consent is refreshed", async () => {
  const { repo, request, network, rows, privateDoc } = privateLibrary();
  await repo.add(privateDoc);
  await repo.open(doc.id);
  rows.transcriptSync = {
    value: { enabled: true },
    updatedAtMs: 1,
    version: 1,
  };
  await loadTranscriptSync(api);
  network.offline = true;
  const local = await repo.save(
    doc.id,
    (p) => ({ ...p, sentence: 1, audioMs: 2000 }),
    true,
  );
  const { result } = renderHook(() =>
    useReaderProgress({
      pending: true,
      initial: local.record,
      repository: repo,
      controller: { current: null },
      scrollCheckpoint: { current: null },
      lastAudioSave: { current: 2000 },
      onCloudPosition: vi.fn(),
    }),
  );
  await act(async () => {});
  rows.transcriptSync = {
    value: { enabled: false },
    updatedAtMs: 2,
    version: 2,
  };
  network.offline = false;
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(request).not.toHaveBeenCalled();
  expect(result.current.error).toBe("");
  expect((await repo.open(doc.id)).roaming?.dirty).toEqual([]);
  expect(api.putSetting).toHaveBeenCalled();
});

it.each([false, true])(
  "keeps a seek during a cache write (flush now %s)",
  async (immediate) => {
    const { repo, cache, cloud, sync, mount } = await reader();
    const { result } = mount();
    await act(async () => {
      await sync.mock.results[0].value;
    });
    const peer = new ReadingRepository(undefined, new Cache(), cloud.request);
    await peer.open(doc.id);
    await peer.save(doc.id, (p) => ({ ...p, audioMs: 3500, bookmarks: [0] }));
    const put = cache.put.bind(cache);
    let written = false;
    let flushing: Promise<unknown> | undefined;
    vi.spyOn(cache, "put").mockImplementationOnce(async (key, value) => {
      result.current.changeProgress({ audioMs: 7200 });
      if (immediate) flushing = result.current.flush();
      await put(key, value);
      written = true;
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(written).toBe(true);
    expect(result.current.record.progress.audioMs).toBe(7200);
    await act(async () => {
      await (flushing ?? result.current.flush());
    });
    expect((await repo.open(doc.id)).record.progress).toMatchObject({
      audioMs: 7200,
      bookmarks: [0],
    });
  },
);

it.each([false, true])(
  "reports an idle private capture conflict (remote bookmark %s)",
  async (bookmark) => {
    const { repo, request, network, rows, privateDoc } = privateLibrary();
    const peer = new ReadingRepository(undefined, new Cache(), request);
    await repo.add(privateDoc);
    await peer.add(privateDoc);
    await repo.open(doc.id);
    await peer.open(doc.id);
    network.offline = true;
    const local = await repo.save(
      doc.id,
      (p) => ({ ...p, sentence: 1, audioMs: 1200 }),
      true,
    );
    await peer.save(
      doc.id,
      (p) => ({ ...p, audioMs: 400, bookmarks: bookmark ? [0] : [] }),
      true,
    );
    const options = {
      pending: true,
      initial: local.record,
      repository: repo,
      controller: { current: null },
      scrollCheckpoint: { current: null },
      lastAudioSave: { current: 1200 },
      onCloudPosition: vi.fn(),
    };
    const { result } = renderHook(() => useReaderProgress(options));
    await act(async () => {});
    network.offline = false;
    await peer.syncAll();
    const before = structuredClone(rows);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current.error).toContain("another device");
    const pair = await repo.comparePlaces(privateDoc);
    expect(pair.local.progress.audioMs).toBe(1200);
    expect(pair.remote.progress.audioMs).toBe(400);
    expect(pair.local.progress.bookmarks).toEqual(bookmark ? [0] : []);
    expect(rows).toEqual(before);
    expect(request).not.toHaveBeenCalled();
  },
);

it("retries a failed bookmark checkpoint on page hide", async () => {
  const { repo, mount, sync, saved } = await reader();
  sync.mockResolvedValue(saved);
  const { result } = mount();
  await act(async () => {});
  vi.spyOn(repo, "save").mockRejectedValueOnce(Error("disk full"));
  act(() => result.current.changeProgress({ bookmarks: [1] }));
  await act(async () => {
    await expect(result.current.flush()).rejects.toThrow("disk full");
  });
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  try {
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect((await repo.open(doc.id)).record.progress.bookmarks).toEqual([1]);
  } finally {
    dialog.remove();
  }
});

it("keeps the preview after a failed cache write", async () => {
  const { repo, mount, sync, saved } = await reader();
  sync.mockResolvedValue(saved);
  const { result } = mount();
  await act(async () => {});
  vi.spyOn(repo, "open").mockImplementationOnce(async (_, accept) => {
    const next = {
      ...saved.record,
      version: 5,
      progress: {
        ...saved.record.progress,
        sentence: 0,
        audioMs: 9100,
      },
    };
    if (!accept?.(next)) throw Error("remote rejected unexpectedly");
    throw Error("storage quota");
  });
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(result.current.error).toContain("storage quota");
  expect(result.current.record).toEqual(saved.record);
});

it.each([false, true])(
  "retries an idle offline checkpoint on reconnect (remote edit %s)",
  async (edited) => {
    const { cloud, repo, sync, mount, saved } = await reader();
    cloud.offline = true;
    const { result } = mount();
    await act(async () => {
      await sync.mock.results[0].value;
    });
    expect(result.current.error).toBe("");
    cloud.offline = false;
    if (edited) {
      const other = new ReadingRepository(
        undefined,
        new Cache(),
        cloud.request,
      );
      await other.open(doc.id);
      await other.save(doc.id, (p) => ({ ...p, audioMs: 6000 }));
    }
    const remote = structuredClone(cloud.remote);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    if (edited) {
      expect(result.current.error).toContain("another device");
      expect(cloud.remote).toEqual(remote);
      const pair = await repo.comparePlaces(doc);
      expect(pair.local.progress).toEqual(saved.record.progress);
      expect(pair.remote.progress.audioMs).toBe(6000);
    } else {
      expect(cloud.remote?.progress).toEqual(saved.record.progress);
      expect((await repo.open(doc.id)).pending).toBe(false);
      expect(result.current.error).toBe("");
    }
  },
);

it("does not clear a selected comparison on page hide", async () => {
  const { repo, sync, mount, saved } = await reader();
  sync.mockRejectedValueOnce(conflict()).mockResolvedValue(saved);
  const save = vi.spyOn(repo, "save");
  const { result } = mount();
  await act(async () => {});
  expect(result.current.error).toContain("another device");
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  try {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(result.current.error).toContain("another device");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
  }
});

it("saves a newer edit before showing a delayed conflict", async () => {
  vi.useFakeTimers();
  const { repo, sync, mount } = await reader();
  let reject!: (reason: Error) => void;
  sync
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockRejectedValueOnce(conflict());
  const { result } = mount();
  act(() => result.current.changeProgress({ sentence: 0, audioMs: 450 }));
  await act(async () => reject(conflict()));
  expect(result.current.error).toBe("");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  expect(result.current.error).toContain("another device");
  const pair = await repo.comparePlaces(doc);
  expect(pair.local.progress).toMatchObject({ sentence: 0, audioMs: 450 });
});

it("saves on page hide with a study dialog open", async () => {
  const { repo, sync, mount, saved } = await reader();
  sync.mockResolvedValue(saved);
  const { result } = mount();
  await act(async () => {});
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  try {
    act(() => result.current.changeProgress({ audioMs: 2300 }));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect((await repo.open(doc.id)).record.progress.audioMs).toBe(2300);
  } finally {
    dialog.remove();
  }
});
