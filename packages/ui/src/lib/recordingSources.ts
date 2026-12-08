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
): AsyncGenerator<LibraryEpisode> {
  const session = api.token;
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
  if (api.token !== session) throw Error("Account changed.");
  if (local) yield { ...local, source: "daemon" };

  if (api.token !== session) throw Error("Account changed.");
  const saved = await nativeEpisodeDownloads()
    ?.list?.()
    .catch(() => []);
  const offline = saved?.map(driveLibraryEpisode).find(matches);
  if (api.token !== session) throw Error("Account changed.");
  if (offline) yield offline;
  if (api.token !== session) throw Error("Account changed.");
  if (!getAudioSync().enabled) return;
  const files = captureId
    ? await drive.listReviewEpisodeFiles(episodeId, captureId)
    : await drive.listReviewEpisodeFiles(episodeId);
  if (api.token !== session) throw Error("Account changed.");
  for (const ep of assembleDriveEpisodes(files).map(driveLibraryEpisode)) {
    if (matches(ep)) yield ep;
  }
}
