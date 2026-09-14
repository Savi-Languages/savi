import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import type { DriveEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import { api, drive } from "@savi/ui";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import type { Sidecar } from "../../../packages/ui/src/lib/types";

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
const pending = new Map<string, Promise<string>>();
export async function localFile(
  fileId: string,
  extension: ".m4a" | ".json",
  revision?: string,
  directory = Directory.Cache,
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
      const token = await drive.accessToken();
      sameAccount();
      await FileTransfer.downloadFile({
        url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        path: temp.uri,
        headers: { Authorization: `Bearer ${token}` },
      });
      if (accountSubject(api.token) !== owner)
        throw Error("Account changed during download");
      const stat = await Filesystem.stat({
        path: path + ".partial",
        directory,
      });
      if (stat.size === 0) throw Error("The downloaded recording is empty");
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
export async function mobileAudio(episode: LibraryEpisode) {
  if (!episode.drive)
    throw Error("This recording must be synced from Savi desktop first.");
  return {
    url: Capacitor.convertFileSrc(
      await savedOrCached(
        episode.drive.audioFileId,
        ".m4a",
        episode.drive.audioRevision,
      ),
    ),
  };
}
export async function mobileSidecar(episode: LibraryEpisode): Promise<Sidecar> {
  const check = accountGuard();
  if (!episode.drive)
    throw Error("This transcript must be synced from Savi desktop first.");
  const uri = await savedOrCached(
    episode.drive.sidecarFileId,
    ".json",
    episode.drive.sidecarRevision,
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
async function savedOrCached(
  fileId: string,
  extension: ".m4a" | ".json",
  revision?: string,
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
  ];
}
function ignoreMissing(error: unknown) {
  if ((error as { code?: string })?.code !== "OS-PLUG-FILE-0008") throw error;
}
export const mobileDownloads = {
  async has(ep: LibraryEpisode) {
    const check = accountGuard();
    try {
      for (const [id, ext, rev] of episodeFiles(ep)) {
        check();
        if (
          (
            await Filesystem.stat({
              path: await mediaPath(id, ext, rev),
              directory: Directory.Data,
            })
          ).size <= 0
        )
          return false;
      }
      check();
      return true;
    } catch {
      return false;
    }
  },
  async download(ep: LibraryEpisode) {
    const check = accountGuard();
    for (const [id, ext, rev] of episodeFiles(ep)) {
      check();
      await localFile(id, ext, rev, Directory.Data);
      check();
    }
  },
  async remove(ep: LibraryEpisode) {
    const check = accountGuard(),
      owner = accountSubject(api.token);
    for (const [id, ext] of episodeFiles(ep))
      for (const directory of [Directory.Data, Directory.Cache]) {
        const path = await pathFor(id, owner);
        check();
        await Filesystem.rmdir({ path, directory, recursive: true }).catch(
          ignoreMissing,
        );
        // Pre-revision builds stored one file directly under media/.
        await Filesystem.deleteFile({ path: path + ext, directory }).catch(
          ignoreMissing,
        );
      }
    check();
  },
};
