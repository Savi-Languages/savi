import { Preferences } from "@capacitor/preferences";
import { sameFiles, type SavedEpisode } from "./media/saved";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import { Capacitor } from "@capacitor/core";
import {
  driveLibraryEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "../../../packages/ui/src/lib/driveLibrary";
import { api, drive } from "@savi/ui";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import type { DownloadCursor } from "@ui/lib/episodeDownloads";
import type { Sidecar } from "../../../packages/ui/src/lib/types";
import { mediaPath, inspectFile, episodeFiles, pathFor } from "./media/storage";
import {
  readSaved,
  fileSizes,
  verifyFiles,
  writeSaved,
  savedCandidates,
  available,
  recordingOrder,
  indexed,
} from "./media/saved";
export { libraryCache } from "./media/storage";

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

async function readTranscript(uri: string): Promise<Sidecar> {
  const { data } = await Filesystem.readFile({
    path: uri,
    encoding: Encoding.UTF8,
  });
  const parsed = JSON.parse(String(data));
  if (!Array.isArray(parsed?.lines))
    throw Error("The saved transcript is invalid");
  return parsed;
}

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
  const validate = async (uri: string) => {
    if (directory !== Directory.Data) return;
    await inspectFile(uri, revision);
    // A syntactically bad response must not become a permanent cache hit.
    if (extension === ".json") await readTranscript(uri);
  };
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
        await validate(uri);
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
      await validate(temp.uri);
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
  // Only writers and migrations need the queue. Read the last committed
  // revision while a replacement is being transferred to its own path.
  const owner = accountSubject(api.token);
  const check = accountGuard();
  const entry = (await savedCandidates(owner)).find(
    ({ episode }) => episode.captureId === ep.drive!.captureId,
  );
  if (
    !entry ||
    !sameFiles(ep, entry.episode, true) ||
    !(await available(entry, owner))
  )
    throw Error("Saved recording unavailable. Retry the download.");
  check();
  const uri = await savedOrCached(...file, true);
  check();
  return uri;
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
  const parsed = await readTranscript(uri);
  check();
  return parsed;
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
type Asset = ReturnType<typeof episodeFiles>[number];
function uniqueFiles(entries: SavedEpisode[]) {
  const files = new Map<string, Asset>();
  for (const { episode } of entries) {
    for (const file of episodeFiles(driveLibraryEpisode(episode))) {
      files.set(JSON.stringify(file), file);
    }
  }
  return files;
}

// Interrupted batches can be retried offline. Track these files separately
// so they count toward disk usage without appearing as playable recordings.
async function trackedFiles(entries: SavedEpisode[], owner: string) {
  const key = await pathFor("saved-transfers-v1", owner);
  const { value } = await Preferences.get({ key });
  const files = uniqueFiles(entries);
  if (value) {
    for (const file of JSON.parse(value) as Asset[])
      files.set(JSON.stringify(file), file);
  }
  return { key, files };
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
      const tracked = await trackedFiles(entries, owner);
      for (const ep of episodes) {
        for (const file of episodeFiles(ep))
          tracked.files.set(JSON.stringify(file), file);
      }
      check();
      await Preferences.set({
        key: tracked.key,
        value: JSON.stringify([...tracked.files.values()]),
      });
      check();
      for (const [index, ep] of episodes.entries()) {
        check();
        for (const [id, ext, rev] of episodeFiles(ep)) {
          await localFile(id, ext, rev, Directory.Data, transfer);
          check();
        }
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
      const committed = [...staged.values()];
      await writeSaved(committed, owner);
      check();
      // Only after the index commits can a superseded revision be retired.
      // Two different recordings can still refer to the same Drive file.
      const retained = uniqueFiles(committed);
      let clean = true;
      for (const [key, [id, ext, rev]] of tracked.files) {
        if (retained.has(key)) continue;
        const path = await mediaPath(id, ext, rev, owner);
        check();
        await Filesystem.deleteFile({ path, directory: Directory.Data })
          .catch(ignoreMissing)
          .catch(() => {
            clean = false;
          });
      }
      check();
      if (clean)
        await Preferences.remove({ key: tracked.key }).catch(() => {
          // A later save can retry this cleanup using the retained file index.
        });
      check();
    });
  }
  return {
    savedSidecar: (episode: LibraryEpisode) => mobileSidecar(episode, true),
    storageBytes() {
      return serial(async (owner, check) => {
        const saved = await readSaved(owner);
        check();
        let bytes = 0;
        const { files } = await trackedFiles(saved, owner);
        for (const [id, ext, rev] of files.values()) {
          const path = await mediaPath(id, ext, rev, owner);
          check();
          const stat = await Filesystem.stat({
            path,
            directory: Directory.Data,
          }).catch(ignoreMissing);
          check();
          if (stat) bytes += stat.size;
        }
        return bytes;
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
          const available = await indexed(ep, owner, true);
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
        const selected = entries.find(
          (e) => e.episode.captureId === ep.drive?.captureId,
        );
        if (!selected) return;
        if (!sameFiles(ep, selected.episode))
          throw Error("The download changed. Refresh before removing it.");
        const keep = entries.filter((e) => e !== selected);
        const retained = uniqueFiles(keep);
        const sharedIds = new Set([...retained.values()].map(([id]) => id));
        for (const file of episodeFiles(ep)) {
          const [id, ext, rev] = file;
          if (retained.has(JSON.stringify(file))) continue;
          for (const directory of [Directory.Data, Directory.Cache]) {
            if (sharedIds.has(id)) {
              const path = await mediaPath(id, ext, rev, owner);
              check();
              await Filesystem.deleteFile({ path, directory }).catch(
                ignoreMissing,
              );
              continue;
            }
            const path = await pathFor(id, owner);
            check();
            await Filesystem.rmdir({ path, directory, recursive: true }).catch(
              ignoreMissing,
            );
            await Filesystem.deleteFile({ path: path + ext, directory }).catch(
              ignoreMissing,
            );
          }
        }
        check();
        await writeSaved(keep, owner);
        check();
      });
    },
  };
}
export const mobileDownloads = createMobileDownloads();
