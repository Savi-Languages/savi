import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  files: new Map<string, string>(),
  download: vi.fn(),
  removeError: null as Error | null,
  owner: "alice",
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
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: { get: async () => ({ value: null }), set: async () => {} },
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
      const key = directory + "/" + path;
      if (!m.files.has(key)) throw Error("missing");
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
import { mobileAudio, mobileDownloads } from "./mediaCache";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
const ep = {
  id: "ep",
  lang: "ja",
  source: "drive",
  drive: {
    audioFileId: "audio",
    audioRevision: "v1",
    sidecarFileId: "sidecar",
    sidecarRevision: "s1",
  },
} as LibraryEpisode;
beforeEach(() => {
  m.files.clear();
  m.removeError = null;
  m.owner = "alice";
  m.download
    .mockReset()
    .mockImplementation(async ({ path }: { path: string }) =>
      m.files.set(path.replace("file:///", ""), "valid recording"),
    );
});
it("refreshes a changed Drive recording even when its file ID is unchanged", async () => {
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
});
it("does not reuse another account media", async () => {
  const a = await mobileAudio(ep);
  m.owner = "bob";
  const b = await mobileAudio(ep);
  expect(a.url).not.toBe(b.url);
  expect(m.download).toHaveBeenCalledTimes(2);
});

it("pins both media files separately from the evictable playback cache and removes the download", async () => {
  await mobileAudio(ep);
  expect(await mobileDownloads.has(ep)).toBe(false);
  await mobileDownloads.download(ep);
  expect(await mobileDownloads.has(ep)).toBe(true);
  expect((await mobileAudio(ep)).url).toContain("/DATA/");
  await mobileDownloads.remove(ep);
  expect(await mobileDownloads.has(ep)).toBe(false);
  expect(m.files.size).toBe(0);
});
it("rejects and cleans a download if the account changes during transfer", async () => {
  m.download.mockImplementation(async ({ path }: { path: string }) => {
    m.files.set(path.replace("file:///", ""), "audio");
    m.owner = "bob";
  });
  await expect(mobileDownloads.download(ep)).rejects.toThrow("Account changed");
  expect(m.files.size).toBe(0);
});

it("removing a download also removes its older revisions", async () => {
  await mobileDownloads.download(ep);
  const updated = { ...ep, drive: { ...ep.drive!, audioRevision: "v2" } };
  await mobileDownloads.download(updated);
  await mobileDownloads.remove(updated);
  expect(m.files.size).toBe(0);
});

it("reports a failed removal instead of displaying a false success", async () => {
  await mobileDownloads.download(ep);
  m.removeError = Error("disk unavailable");
  await expect(mobileDownloads.remove(ep)).rejects.toThrow("disk unavailable");
  expect(await mobileDownloads.has(ep)).toBe(true);
});
