import type { LibraryEpisode } from "../../lib/driveLibrary";

export interface Props {
  onOpen?(episode: LibraryEpisode, episodeQueue: LibraryEpisode[]): void;
  onOpenTakes?(episode: LibraryEpisode): void;
  /** Restrict to one show (a `showGroups` key). Empty string = every episode,
   *  which is how the Re-listen page's "browse all" entry point works. */
  showKey?: string;
  onBack?(): void;
}

export type DownloadState = "downloading" | "downloaded";
