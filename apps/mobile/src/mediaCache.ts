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
const pending = new Map<string, Promise<string>>();
async function localFile(
  fileId: string,
  extension: ".m4a" | ".json",
): Promise<string> {
  const owner = accountSubject(api.token);
  const path = (await pathFor(fileId)) + extension;
  const sameAccount = () => {
    if (accountSubject(api.token) !== owner)
      throw Error("Account changed during download");
  };
  const job = pending.get(path);
  if (job) {
    const result = await job;
    sameAccount();
    return result;
  }
  const task = (async () => {
    const { uri } = await Filesystem.getUri({
      path,
      directory: Directory.Cache,
    });
    try {
      const stat = await Filesystem.stat({ path, directory: Directory.Cache });
      if (stat.size > 0) {
        sameAccount();
        return uri;
      }
    } catch {
      /* download */
    }
    await Filesystem.mkdir({
      path: "media",
      directory: Directory.Cache,
      recursive: true,
    }).catch(() => {});
    const temp = await Filesystem.getUri({
      path: path + ".partial",
      directory: Directory.Cache,
    });
    try {
      const token = await drive.accessToken();
      await FileTransfer.downloadFile({
        url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        path: temp.uri,
        headers: { Authorization: `Bearer ${token}` },
      });
      if (accountSubject(api.token) !== owner)
        throw Error("Account changed during download");
      const stat = await Filesystem.stat({
        path: path + ".partial",
        directory: Directory.Cache,
      });
      if (stat.size === 0) throw Error("The downloaded recording is empty");
      await Filesystem.rename({
        from: path + ".partial",
        to: path,
        directory: Directory.Cache,
      });
      return uri;
    } catch (error) {
      await Filesystem.deleteFile({
        path: path + ".partial",
        directory: Directory.Cache,
      }).catch(() => {});
      throw error;
    }
  })().finally(() => pending.delete(path));
  pending.set(path, task);
  return task;
}
export async function mobileAudio(episode: LibraryEpisode) {
  if (!episode.drive)
    throw Error("This recording must be synced from Savi desktop first.");
  return {
    url: Capacitor.convertFileSrc(
      await localFile(episode.drive.audioFileId, ".m4a"),
    ),
  };
}
export async function mobileSidecar(episode: LibraryEpisode): Promise<Sidecar> {
  if (!episode.drive)
    throw Error("This transcript must be synced from Savi desktop first.");
  const uri = await localFile(episode.drive.sidecarFileId, ".json");
  const { data } = await Filesystem.readFile({
    path: uri,
    encoding: Encoding.UTF8,
  });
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
