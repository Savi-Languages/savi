import { daemonApi, drive } from "./instances";
import { getAudioSync, isAudioSyncLoadFailed } from "./audioSyncSettings";
import {
  assembleDriveEpisodes,
  episodeKey,
  loadDriveLibrary,
  mergeLibrary,
  type LibraryEpisode,
} from "./driveLibrary";
import { compareEpisodesLatestFirst } from "./episodeDisplay";
import type { SidecarLine } from "./types";
export type ImmersionMode = "watch" | "explore" | "listen";
export async function immersionLibrary(): Promise<{
  episodes: LibraryEpisode[];
  warnings: string[];
}> {
  const warnings: string[] = [];
  const local = !daemonApi.hasBaseUrl
    ? []
    : await daemonApi
        .getEpisodes()
        .then((r) => r.episodes)
        .catch(() => {
          warnings.push("Local recordings are unavailable.");
          return [];
        });
  const remote = getAudioSync().enabled
    ? await loadDriveLibrary(drive).catch(() => {
        warnings.push("Drive recordings are unavailable.");
        return [];
      })
    : [];
  const episodes = mergeLibrary(local, remote).sort((a, b) =>
    compareEpisodesLatestFirst(b, a),
  );
  // Reuse this metadata arrival; preparation does not hold up the library.
  void import("./reviewPreparation")
    .then((m) => m.prepareLibraryVocabulary(episodes))
    .catch(() => {});
  return { episodes, warnings };
}
/** The merged library plus whether every source answered — for callers that
 *  must not mistake "a source failed" for "not in the library"
 *  (EpisodeResolver). A host with no daemon configured (web) has one source
 *  fewer, not a failed one. */
export async function libraryListing(): Promise<{
  episodes: LibraryEpisode[];
  complete: boolean;
}> {
  let complete = true;
  const local = daemonApi.hasBaseUrl
    ? await daemonApi
        .getEpisodes()
        .then((r) => r.episodes)
        .catch(() => {
          complete = false;
          return [];
        })
    : [];
  // The audio-sync setting itself failed to load: whether Drive should be
  // listed is unknown, so the listing can't be complete.
  if (isAudioSyncLoadFailed()) complete = false;
  const remote = getAudioSync().enabled
    ? await loadDriveLibrary(drive).catch(() => {
        complete = false;
        return [];
      })
    : [];
  return { episodes: mergeLibrary(local, remote), complete };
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
  return episodes.filter(
    (e) =>
      e.id !== current.id &&
      e.lang === current.lang &&
      Boolean(current.show) &&
      e.show === current.show,
  );
}
