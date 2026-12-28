import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import {
  driveLibraryEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "../../../packages/ui/src/lib/driveLibrary";
import { api, drive } from "@savi/ui";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import type { DownloadCursor } from "@ui/lib/episodeDownloads";
import type { Sidecar } from "../../../packages/ui/src/lib/types";

const media = registerPlugin<{
  inspectFile(input: { url: string }): Promise<{ bytes: number; md5: string }>;
}>("SaviMedia");
async function inspectFile(uri: string, revision?: string) {
  const result = await media.inspectFile({ url: uri });
  if (result.bytes <= 0) throw Error("The downloaded file is empty");
  if (
    revision &&
    /^[a-f0-9]{32}$/i.test(revision) &&
    result.md5.toLowerCase() !== revision.toLowerCase()
  )
    throw Error(
      "The downloaded file does not match Drive. It may have changed; " +
        "refresh the library and try again.",
    );
  return result.bytes;
}

async function pathFor(fileId: string, owner = accountSubject(api.token)) {
  const bytes = new TextEncoder().encode(JSON.stringify([owner, fileId]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "media/" +
    Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}
function accountGuard() {
  const owner = accountSubject(api.token);
  return () => {
    if (accountSubject(api.token) !== owner)
      throw Error("Account changed during download");
  };
}
type Transfer = (
  fileId: string,
  path: string,
  check: () => void,
) => Promise<void>;
const transferFromDrive: Transfer = async (fileId, path, check) => {
  check();
  const token = await drive.accessToken();
  check();
  await FileTransfer.downloadFile({
    url:
      `https://www.googleapis.com/drive/v3/files/` +
      `${encodeURIComponent(fileId)}?alt=media`,
    path,
    headers: { Authorization: `Bearer ${token}` },
  });
};
const pending = new Map<string, Promise<string>>();
export async function localFile(
  fileId: string,
  extension: ".m4a" | ".json",
  revision?: string,
  directory = Directory.Cache,
  transfer: Transfer = transferFromDrive,
): Promise<string> {
  const owner = accountSubject(api.token);
  const path = await mediaPath(fileId, extension, revision, owner);
  const sameAccount = () => {
    if (accountSubject(api.token) !== owner)
      throw Error("Account changed during download");
  };
  const pendingKey = directory + path;
  const job = pending.get(pendingKey);
  if (job) {
    const result = await job;
    sameAccount();
    return result;
  }
  const task = (async () => {
    const { uri } = await Filesystem.getUri({
      path,
      directory,
    });
    try {
      const stat = await Filesystem.stat({ path, directory });
      if (stat.size > 0) {
        if (directory === Directory.Data) await inspectFile(uri, revision);
        sameAccount();
        return uri;
      }
    } catch {
      /* download */
    }
    await Filesystem.mkdir({
      path: path.slice(0, path.lastIndexOf("/")),
      directory,
      recursive: true,
    }).catch(() => {});
    const temp = await Filesystem.getUri({
      path: path + ".partial",
      directory,
    });
    try {
      sameAccount();
      await transfer(fileId, temp.uri, sameAccount);
      if (accountSubject(api.token) !== owner)
        throw Error("Account changed during download");
      const stat = await Filesystem.stat({
        path: path + ".partial",
        directory,
      });
      if (stat.size === 0) throw Error("The downloaded recording is empty");
      if (directory === Directory.Data) await inspectFile(temp.uri, revision);
      sameAccount();
      await Filesystem.rename({
        from: path + ".partial",
        to: path,
        directory,
      });
      sameAccount();
      return uri;
    } catch (error) {
      await Filesystem.deleteFile({
        path: path + ".partial",
        directory,
      }).catch(() => {});
      throw error;
    }
  })().finally(() => pending.delete(pendingKey));
  pending.set(pendingKey, task);
  return task;
}
async function playbackFile(
  ep: LibraryEpisode,
  file: [string, ".m4a" | ".json", string | undefined],
) {
  if (ep.playback === "drive") return localFile(...file);
  if (ep.playback !== "saved") return savedOrCached(...file);
  return serial(async (owner, check) => {
    if (!(await indexed(ep, owner).catch(() => false)))
      throw Error("Saved recording unavailable. Retry the download.");
    check();
    const uri = await savedOrCached(...file, true);
    check();
    return uri;
  });
}
export async function mobileAudio(episode: LibraryEpisode) {
  if (!episode.drive)
    throw Error("This recording must be synced from Savi desktop first.");
  const check = accountGuard();
  const uri = await playbackFile(episode, episodeFiles(episode)[0]);
  check();
  return { url: Capacitor.convertFileSrc(uri) };
}
export async function mobileSidecar(
  episode: LibraryEpisode,
  savedOnly = false,
): Promise<Sidecar> {
  const check = accountGuard();
  if (!episode.drive)
    throw Error("This transcript must be synced from Savi desktop first.");
  const uri = await playbackFile(
    savedOnly ? { ...episode, playback: "saved" } : episode,
    episodeFiles(episode)[1],
  );
  const { data } = await Filesystem.readFile({
    path: uri,
    encoding: Encoding.UTF8,
  });
  check();
  const parsed = JSON.parse(String(data));
  if (!Array.isArray(parsed.lines))
    throw Error("The saved transcript is invalid");
  return parsed;
}

export const libraryCache = {
  scope: () => accountSubject(api.token),
  async read(owner: string): Promise<DriveEpisode[]> {
    const key = await pathFor("library", owner);
    const { value } = await Preferences.get({ key });
    return value ? JSON.parse(value) : [];
  },
  async write(episodes: DriveEpisode[], owner: string): Promise<void> {
    const key = await pathFor("library", owner);
    await Preferences.set({ key, value: JSON.stringify(episodes) });
  },
};

async function mediaPath(
  fileId: string,
  extension: string,
  revision?: string,
  owner = accountSubject(api.token),
) {
  const folder = await pathFor(fileId, owner);
  const version = await pathFor(
    JSON.stringify([fileId, revision ?? "legacy"]),
    owner,
  );
  return folder + "/" + version.slice(version.lastIndexOf("/") + 1) + extension;
}
export async function savedOrCached(
  fileId: string,
  extension: ".m4a" | ".json",
  revision?: string,
  savedOnly = false,
) {
  const check = accountGuard();
  const path = await mediaPath(fileId, extension, revision);
  let saved: string | undefined;
  try {
    if ((await Filesystem.stat({ path, directory: Directory.Data })).size > 0)
      saved = (await Filesystem.getUri({ path, directory: Directory.Data }))
        .uri;
  } catch {
    /* Not explicitly saved. */
  }
  check();
  if (savedOnly && !saved) throw Error("The saved transcript is unavailable.");
  const uri = saved ?? (await localFile(fileId, extension, revision));
  check();
  return uri;
}
function episodeFiles(
  ep: LibraryEpisode,
): [string, ".m4a" | ".json", string | undefined][] {
  if (!ep.drive) throw Error("Sync this recording before downloading it");
  return [
    [ep.drive.audioFileId, ".m4a", ep.drive.audioRevision],
    [ep.drive.sidecarFileId, ".json", ep.drive.sidecarRevision],
    ...(ep.drive.recapFileId
      ? [
          [ep.drive.recapFileId, ".m4a", ep.drive.recapRevision] as [
            string,
            ".m4a",
            string | undefined,
          ],
        ]
      : []),
  ];
}
function ignoreMissing(error: unknown) {
  if ((error as { code?: string })?.code !== "OS-PLUG-FILE-0008") throw error;
}
// A per-owner queue covers file publication, index changes, migration and
// removal. Queued work rechecks its owner before touching files; an account
// switch never redirects an old operation to the new account's namespace.
const operations = new Map<string, Promise<unknown>>();
function serial<T>(
  fn: (owner: string, check: () => void) => Promise<T>,
): Promise<T> {
  const owner = accountSubject(api.token),
    check = accountGuard();
  const job = (operations.get(owner) ?? Promise.resolve())
    .catch(() => {})
    .then(() => {
      check();
      return fn(owner, check);
    });
  operations.set(owner, job);
  void job
    .finally(() => {
      if (operations.get(owner) === job) operations.delete(owner);
    })
    .catch(() => {});
  return job;
}
type SavedEpisode = { episode: DriveEpisode; sizes: number[] };
async function fileSizes(
  ep: LibraryEpisode,
  owner: string,
  coreOnly = false,
): Promise<number[]> {
  const sizes: number[] = [];
  for (const [id, ext, rev] of coreOnly
    ? episodeFiles(ep).slice(0, 2)
    : episodeFiles(ep)) {
    const stat = await Filesystem.stat({
      path: await mediaPath(id, ext, rev, owner),
      directory: Directory.Data,
    });
    if (stat.size <= 0) throw Error("The saved recording is incomplete");
    sizes.push(stat.size);
  }
  return sizes;
}
async function savedManifest(owner: string): Promise<SavedEpisode[] | null> {
  const { value } = await Preferences.get({
    key: await pathFor("saved-library-v1", owner),
  });
  if (value !== null) {
    const entries: unknown = JSON.parse(value);
    if (!Array.isArray(entries))
      throw Error("The downloaded library index could not be read");
    return entries;
  }
  return null;
}
async function readSaved(owner: string): Promise<SavedEpisode[]> {
  const current = await savedManifest(owner);
  if (current) return current;
  // Upgrade pre-index installations using only this owner's old manifest and
  // persistent files. A later empty online cache cannot erase these entries.
  const entries: SavedEpisode[] = [];
  for (const episode of await libraryCache.read(owner)) {
    try {
      entries.push({
        episode,
        sizes: await fileSizes(driveLibraryEpisode(episode), owner, true),
      });
    } catch {
      /* not downloaded */
    }
  }
  await writeSaved(entries, owner);
  return entries;
}
async function writeSaved(entries: SavedEpisode[], owner: string) {
  await Preferences.set({
    key: await pathFor("saved-library-v1", owner),
    value: JSON.stringify(entries),
  });
}
async function indexed(ep: LibraryEpisode, owner: string) {
  const files = episodeFiles(ep);
  const saved = (await readSaved(owner)).find(
    ({ episode }) => episode.captureId === ep.drive!.captureId,
  );
  if (!saved) return false;
  const stored = episodeFiles(driveLibraryEpisode(saved.episode));
  if (JSON.stringify(files) !== JSON.stringify(stored)) return false;
  const sizes = await fileSizes(ep, owner);
  return sizes.every((size, i) => size === saved.sizes[i]);
}
async function verifyFiles(
  ep: LibraryEpisode,
  owner: string,
  check: () => void,
) {
  for (const [id, ext, rev] of episodeFiles(ep)) {
    if (!rev || !/^[a-f0-9]{32}$/i.test(rev))
      throw Error(
        "Drive did not provide a checksum for this recording. Staying " +
          "connected; refresh the library and try again.",
      );
    const { uri } = await Filesystem.getUri({
      path: await mediaPath(id, ext, rev, owner),
      directory: Directory.Data,
    });
    await inspectFile(uri, rev);
    check();
  }
}

// Old installations have a cached remote manifest but no download index.
// A targeted lookup checks only its own candidates, without migrating or
// enumerating the other recordings on disk.
type Candidate = { episode: DriveEpisode; sizes?: number[] };
async function savedCandidates(owner: string): Promise<Candidate[]> {
  return (
    (await savedManifest(owner)) ??
    (await libraryCache.read(owner)).map((episode) => ({ episode }))
  );
}
async function available(entry: Candidate, owner: string): Promise<boolean> {
  try {
    const actual = await fileSizes(
      driveLibraryEpisode(entry.episode),
      owner,
      true,
    );
    const expected = entry.sizes;
    return !expected || actual.every((n, i) => n === expected[i]);
  } catch {
    return false;
  }
}
function recordingOrder(
  a: DriveEpisode,
  b: Pick<DriveEpisode, "createdAtMs" | "captureId">,
) {
  return (
    (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0) ||
    (a.captureId < b.captureId ? -1 : a.captureId > b.captureId ? 1 : 0)
  );
}
export function createMobileDownloads(transfer: Transfer = transferFromDrive) {
  function saveBatch(
    episodes: LibraryEpisode[],
    batch?: {
      progress: (value: { done: number; total: number }) => void;
      check: () => void;
    },
  ) {
    return serial(async (owner, guard) => {
      const check = () => {
        guard();
        batch?.check();
      };
      const entries = await readSaved(owner);
      const staged = new Map(entries.map((e) => [e.episode.captureId, e]));
      check();
      for (const [index, ep] of episodes.entries()) {
        check();
        for (const [id, ext, rev] of episodeFiles(ep)) {
          await localFile(id, ext, rev, Directory.Data, transfer);
          check();
        }
        await mobileSidecar({ ...ep, playback: undefined });
        check();
        const sizes = await fileSizes(ep, owner);
        check();
        staged.set(ep.drive!.captureId, { episode: ep.drive!, sizes });
        batch?.progress({ done: index + 1, total: episodes.length });
      }
      // Keep old pointers durable until every new revision verifies.
      if (batch) {
        for (const ep of episodes) {
          check();
          if (staged.get(ep.drive!.captureId)?.episode !== ep.drive)
            throw Error("Duplicate capture in Drive library. Refresh first.");
          await verifyFiles(ep, owner, check);
        }
      }
      check();
      await writeSaved([...staged.values()], owner);
      check();
    });
  }
  return {
    savedSidecar: (episode: LibraryEpisode) => mobileSidecar(episode, true),
    storageBytes() {
      return serial(async (owner, check) => {
        const saved = await readSaved(owner);
        check();
        return saved.reduce(
          (sum, row) => row.sizes.reduce((n, size) => n + size, sum),
          0,
        );
      });
    },
    list(
      matches?: (episode: DriveEpisode) => boolean,
    ): Promise<DriveEpisode[]> {
      return serial(async (owner, check) => {
        const entries = matches
            ? await savedCandidates(owner)
            : await readSaved(owner),
          result: DriveEpisode[] = [];
        for (const entry of entries) {
          if (
            (!matches || matches(entry.episode)) &&
            (await available(entry, owner))
          )
            result.push(entry.episode);
          check();
        }
        check();
        return result;
      });
    },
    recent(lang: string, limit: number, after?: DownloadCursor) {
      return serial(async (owner, check) => {
        const rows = (await savedCandidates(owner))
          .filter(
            ({ episode }) =>
              episode.lang === lang &&
              (!after || recordingOrder(episode, after) > 0),
          )
          .sort((a, b) => recordingOrder(a.episode, b.episode));
        check();
        const page = rows.slice(0, Math.max(1, Math.min(limit, 24)));
        const episodes: DriveEpisode[] = [];
        for (const row of page) {
          if (await available(row, owner)) episodes.push(row.episode);
          check();
        }
        const last = page.at(-1)?.episode;
        const next =
          last && page.length < rows.length
            ? { createdAtMs: last.createdAtMs ?? 0, captureId: last.captureId }
            : undefined;
        return { episodes, next };
      });
    },
    find(matches: (episode: LibraryEpisode) => boolean) {
      return serial(async (owner, check) => {
        const entries = await savedCandidates(owner);
        check();
        for (const entry of entries) {
          const ep = driveLibraryEpisode(entry.episode);
          if (!matches(ep)) continue;
          const saved = await available(entry, owner);
          check();
          if (saved) return ep;
        }
        return null;
      });
    },
    async has(ep: LibraryEpisode) {
      try {
        return await serial(async (owner, check) => {
          const available = await indexed(ep, owner);
          check();
          return available;
        });
      } catch {
        return false;
      }
    },
    // Full verification is used before disconnect. Routine list refreshes only
    // stat the exact saved revisions instead of rehashing the entire library.
    verify(ep: LibraryEpisode): Promise<boolean> {
      return serial(async (owner, check) => {
        await verifyFiles(ep, owner, check);
        const available = await indexed(ep, owner);
        check();
        return available;
      });
    },
    download(ep: LibraryEpisode): Promise<void> {
      return saveBatch([ep]);
    },
    preserve(
      episodes: DriveEpisode[],
      progress: (value: { done: number; total: number }) => void,
      check: () => void,
    ): Promise<void> {
      return saveBatch(
        episodes.map((ep) => driveLibraryEpisode(ep)),
        {
          progress,
          check,
        },
      );
    },
    remove(ep: LibraryEpisode): Promise<void> {
      return serial(async (owner, check) => {
        const entries = await readSaved(owner);
        check();
        for (const [id, ext] of episodeFiles(ep))
          for (const directory of [Directory.Data, Directory.Cache]) {
            const path = await pathFor(id, owner);
            check();
            await Filesystem.rmdir({ path, directory, recursive: true }).catch(
              ignoreMissing,
            );
            await Filesystem.deleteFile({ path: path + ext, directory }).catch(
              ignoreMissing,
            );
          }
        check();
        await writeSaved(
          entries.filter((e) => e.episode.captureId !== ep.drive!.captureId),
          owner,
        );
        check();
      });
    },
  };
}
export const mobileDownloads = createMobileDownloads();
