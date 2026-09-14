import type { LibraryEpisode } from "./driveLibrary";
export interface EpisodeDownloads {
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
