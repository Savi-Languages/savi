import {
  trashDriveEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "./driveLibrary";
import type { EpisodeDownloads } from "./episodeDownloads";
/** Native saved files cannot upload themselves. Keep them until Drive confirms
 * deletion so a failed/revoked request never discards the only accessible copy.
 * The desktop uploader requires the opposite order; preserve that behavior. */
export async function deleteLibraryEpisode(
  episode: LibraryEpisode,
  driveCopy: DriveEpisode | undefined,
  dependencies: {
    daemon: { deleteEpisode(id: string): Promise<unknown> };
    drive: { trashFile(id: string): Promise<unknown> };
    downloads: Pick<EpisodeDownloads, "remove"> | null;
    check(): void;
  },
): Promise<void> {
  const { daemon, drive, downloads, check } = dependencies;
  check();
  if (episode.source === "daemon") {
    await daemon.deleteEpisode(episode.id);
    check();
  }
  if (driveCopy) {
    const { failed } = await trashDriveEpisode(
      {
        trashFile: async (id) => {
          check();
          await drive.trashFile(id);
          check();
        },
      },
      driveCopy,
    );
    check();
    if (failed.length)
      throw Error(
        `${failed.length} Drive file${failed.length === 1 ? "" : "s"} ` +
          `could not ` +
          `be trashed. ` +
          (episode.source === "drive" && downloads
            ? "The download is kept on this device."
            : "The local copy was already deleted."),
      );
  }
  if (episode.source === "drive" && downloads) {
    check();
    await downloads.remove(episode);
    check();
  }
}
