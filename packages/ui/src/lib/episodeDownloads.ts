import {
  driveLibraryEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "./driveLibrary";
export interface DownloadCursor {
  createdAtMs: number;
  captureId: string;
}
export interface EpisodeDownloads {
  storageBytes?(): Promise<number>;
  savedSidecar?(episode: LibraryEpisode): Promise<import("./types").Sidecar>;
  /** Publish a verified batch in one index update. */
  preserve?(
    episodes: DriveEpisode[],
    progress: (value: { done: number; total: number }) => void,
    check: () => void,
  ): Promise<void>;
  recent?(
    lang: string,
    limit: number,
    after?: DownloadCursor,
  ): Promise<{
    episodes: DriveEpisode[];
    next?: DownloadCursor;
  }>;
  find?(
    matches: (episode: LibraryEpisode) => boolean,
  ): Promise<LibraryEpisode | null>;
  list?(matches?: (episode: DriveEpisode) => boolean): Promise<DriveEpisode[]>;
  verify?(episode: LibraryEpisode): Promise<boolean>;
  has(episode: LibraryEpisode): Promise<boolean>;
  download(episode: LibraryEpisode): Promise<void>;
  remove(episode: LibraryEpisode): Promise<void>;
}
let host: EpisodeDownloads | null = null;
export function configureEpisodeDownloads(value: EpisodeDownloads | null) {
  host = value;
}
export function nativeEpisodeDownloads() {
  return host;
}

/** Explicitly saved copies keep their exact audio/transcript revision until
 * removed and downloaded again, just as a local desktop copy wins its twin. */
export function withSavedEpisodes(
  remote: DriveEpisode[],
  saved: DriveEpisode[],
): DriveEpisode[] {
  const all = new Map(remote.map((ep) => [ep.captureId, ep]));
  for (const ep of saved) all.set(ep.captureId, ep);
  return [...all.values()];
}
export async function preserveDriveEpisodes(
  episodes: DriveEpisode[],
  downloads: EpisodeDownloads,
  disconnect: () => Promise<void>,
  progress: (value: { done: number; total: number }) => void,
  check: () => void = () => {},
): Promise<void> {
  progress({ done: 0, total: episodes.length });
  if (downloads.preserve && episodes.length) {
    check();
    await downloads.preserve(episodes, progress, check);
    check();
    return disconnect();
  }
  for (let i = 0; i < episodes.length; i++) {
    check();
    await downloads.download(driveLibraryEpisode(episodes[i]));
    check();
    progress({ done: i + 1, total: episodes.length });
  }
  for (const ep of episodes) {
    check();
    if (
      !(await (downloads.verify ?? downloads.has).call(
        downloads,
        driveLibraryEpisode(ep),
      ))
    )
      throw Error(
        "A recording did not finish downloading. Staying connected so you " +
          "can retry.",
      );
  }
  check();
  await disconnect();
}
