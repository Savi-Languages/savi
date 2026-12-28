import { daemonApi, drive } from "./instances";
import { getAudioSync, isAudioSyncLoadFailed } from "./audioSyncSettings";
import {
  assembleDriveEpisodes,
  driveLibraryEpisode,
  episodeKey,
  loadDriveLibrary,
  mergeLibrary,
  type LibraryEpisode,
} from "./driveLibrary";
import { compareEpisodesLatestFirst, showGroups } from "./episodeDisplay";
import { nativeEpisodeDownloads, withSavedEpisodes } from "./episodeDownloads";
import type { SidecarLine } from "./types";
export type ImmersionMode = "watch" | "explore" | "listen";
async function recordings() {
  const [computer, cloud, device] = await Promise.allSettled([
    daemonApi.hasBaseUrl
      ? daemonApi.getEpisodes().then((result) => result.episodes)
      : Promise.resolve([]),
    getAudioSync().enabled ? loadDriveLibrary(drive) : Promise.resolve([]),
    nativeEpisodeDownloads()?.list?.() ?? Promise.resolve([]),
  ]);
  const warnings: string[] = [];
  if (computer.status === "rejected")
    warnings.push("Local recordings are unavailable.");
  if (cloud.status === "rejected")
    warnings.push("Drive recordings are unavailable.");
  if (device.status === "rejected")
    warnings.push("Downloaded recordings are unavailable.");
  return {
    episodes: mergeLibrary(
      computer.status === "fulfilled" ? computer.value : [],
      withSavedEpisodes(
        cloud.status === "fulfilled" ? cloud.value : [],
        device.status === "fulfilled" ? device.value : [],
      ),
    ),
    warnings,
  };
}
export async function immersionLibrary() {
  const library = await recordings();
  library.episodes.sort((a, b) => compareEpisodesLatestFirst(b, a));
  return library;
}
/** The merged library plus whether every source answered — for callers that
 *  must not mistake "a source failed" for "not in the library"
 *  (EpisodeResolver). A host with no daemon configured (web) has one source
 *  fewer, not a failed one. */
export async function libraryListing(): Promise<{
  episodes: LibraryEpisode[];
  complete: boolean;
}> {
  const { episodes, warnings } = await recordings();
  // The audio-sync setting itself failed to load: whether Drive should be
  // listed is unknown, so the listing can't be complete.
  return { episodes, complete: !warnings.length && !isAudioSyncLoadFailed() };
}
/**
 * The library episode whose audio is this Drive file — from that episode's
 * own files (two small requests), not the whole library: what a restored
 * episode link resolves through. `null` when the file is gone, trashed or no
 * Savi episode's audio; throws when Drive couldn't answer. On a host with a
 * daemon, its local copy of the same episode wins, as in the full listing.
 */
export async function episodeByDriveFile(
  fileId: string,
): Promise<LibraryEpisode | null> {
  const saved = await nativeEpisodeDownloads()
    ?.list?.()
    .catch(() => []);
  const copy = saved?.find((episode) => episode.audioFileId === fileId);
  if (copy) return driveLibraryEpisode(copy);
  const meta = await drive.getFileMeta(fileId);
  const captureId = meta.appProperties?.saviCaptureId;
  if (!captureId || meta.trashed) return null;
  const files = await drive.listCaptureFiles(captureId);
  const remote = assembleDriveEpisodes(files).find(
    (ep) => ep.audioFileId === fileId,
  );
  if (!remote) return null;
  const local = daemonApi.hasBaseUrl
    ? await daemonApi
        .getEpisodes()
        .then((r) => r.episodes)
        .catch(() => [])
    : [];
  const merged = mergeLibrary(local, [remote]);
  const key = episodeKey({ id: remote.episodeId, captureId: remote.captureId });
  return merged.find((ep) => episodeKey(ep) === key) ?? null;
}
/** Keep actual dialogue on either side, never cross a large source-time gap. */
export function coherentScene(
  lines: SidecarLine[],
  index: number,
): SidecarLine[] {
  if (!lines[index]) return [];
  let lo = index,
    hi = index;
  const start = (l: SidecarLine) => l.sourceStartMs ?? l.startMs;
  const end = (l: SidecarLine) =>
    (l.sourceStartMs ?? l.startMs) + l.endMs - l.startMs;
  while (
    lo > 0 &&
    index - lo < 2 &&
    start(lines[lo]) - end(lines[lo - 1]) < 8000
  )
    lo--;
  while (
    hi < lines.length - 1 &&
    hi - index < 2 &&
    start(lines[hi + 1]) - end(lines[hi]) < 8000
  )
    hi++;
  return lines.slice(lo, hi + 1);
}
export function relatedEpisodes(
  episodes: LibraryEpisode[],
  current: LibraryEpisode,
): LibraryEpisode[] {
  const groups = showGroups(episodes);
  const show = groups.keyFor(current);
  if (show === null) return [];
  return episodes.filter(
    (e) =>
      e.id !== current.id &&
      e.lang === current.lang &&
      groups.keyFor(e) === show,
  );
}
