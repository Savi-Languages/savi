import { Filesystem, Directory } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import {
  driveLibraryEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "../../../../packages/ui/src/lib/driveLibrary";
import {
  episodeFiles,
  mediaPath,
  pathFor,
  libraryCache,
  inspectFile,
} from "./storage";

export type SavedEpisode = { episode: DriveEpisode; sizes: number[] };
export async function fileSizes(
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
export async function readSaved(owner: string): Promise<SavedEpisode[]> {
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
export async function writeSaved(entries: SavedEpisode[], owner: string) {
  await Preferences.set({
    key: await pathFor("saved-library-v1", owner),
    value: JSON.stringify(entries),
  });
}
export function sameFiles(
  ep: LibraryEpisode,
  stored: DriveEpisode,
  coreOnly = false,
) {
  const files = episodeFiles(ep);
  const saved = episodeFiles(driveLibraryEpisode(stored));
  return (
    JSON.stringify(coreOnly ? files.slice(0, 2) : files) ===
    JSON.stringify(coreOnly ? saved.slice(0, 2) : saved)
  );
}
export async function indexed(
  ep: LibraryEpisode,
  owner: string,
  coreOnly = false,
) {
  const saved = (await readSaved(owner)).find(
    ({ episode }) => episode.captureId === ep.drive!.captureId,
  );
  if (!saved || !sameFiles(ep, saved.episode, coreOnly)) return false;
  const sizes = await fileSizes(ep, owner, coreOnly);
  return sizes.every((size, i) => size === saved.sizes[i]);
}
export async function verifyFiles(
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
export async function savedCandidates(owner: string): Promise<Candidate[]> {
  return (
    (await savedManifest(owner)) ??
    (await libraryCache.read(owner)).map((episode) => ({ episode }))
  );
}
export async function available(
  entry: Candidate,
  owner: string,
): Promise<boolean> {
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
export function recordingOrder(
  a: DriveEpisode,
  b: Pick<DriveEpisode, "createdAtMs" | "captureId">,
) {
  return (
    (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0) ||
    (a.captureId < b.captureId ? -1 : a.captureId > b.captureId ? 1 : 0)
  );
}
