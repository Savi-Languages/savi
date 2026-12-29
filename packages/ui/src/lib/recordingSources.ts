import { guardAccount } from "./accountSubject";
import { api, daemonApi, drive } from "./instances";
import { getAudioSync } from "./audioSyncSettings";
import { nativeEpisodeDownloads } from "./episodeDownloads";
import {
  assembleDriveEpisodes,
  driveLibraryEpisode,
  type LibraryEpisode,
} from "./driveLibrary";

/** Try one recording on this computer, this device, then Drive. A caller
 * that can play an earlier source never waits on later ones. */
export async function* recordingSources(
  episodeId: string,
  captureId?: string | null,
  lang?: string,
  localOnly = false,
): AsyncGenerator<LibraryEpisode> {
  const check = guardAccount(api);
  const capture = captureId ?? episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  function matches(ep: {
    id: string;
    captureId?: string | null;
    lang?: string | null;
  }) {
    if (lang && ep.lang && ep.lang !== lang) return false;
    if (captureId)
      return (
        ep.captureId === captureId ||
        (!ep.captureId && captureId === "ingest:" + ep.id)
      );
    return (
      ep.id === episodeId ||
      ep.captureId === episodeId ||
      ep.captureId === capture
    );
  }

  const local = daemonApi.hasBaseUrl
    ? await daemonApi
        .getEpisodes({ id: episodeId, captureId: capture })
        .then((r) => r.episodes.find(matches))
        .catch(() => undefined)
    : undefined;
  check();
  if (local) yield { ...local, source: "daemon" };

  check();
  const downloads = nativeEpisodeDownloads();
  const offline = downloads?.find
    ? await downloads.find(matches).catch(() => null)
    : (await downloads?.list?.().catch(() => []))
        ?.map(driveLibraryEpisode)
        .find(matches);
  check();
  if (offline) yield offline;
  check();
  if (localOnly || !getAudioSync().enabled) return;
  const files = captureId
    ? await drive.listReviewEpisodeFiles(episodeId, captureId)
    : await drive.listReviewEpisodeFiles(episodeId);
  check();
  for (const ep of assembleDriveEpisodes(files).map(driveLibraryEpisode)) {
    if (matches(ep)) yield ep;
  }
}
