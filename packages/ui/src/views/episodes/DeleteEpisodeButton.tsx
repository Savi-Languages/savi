import { TitleAndDescription } from "../TitleAndDescription";
import { EpisodeCover } from "../ShowArtwork";
import { useState } from "react";
import type { DriveEpisode, LibraryEpisode } from "../../lib/driveLibrary";
import { displayTitle } from "../../lib/episodeDisplay";
import { accountSubject } from "../../lib/accountSubject";
import { deleteLibraryEpisode } from "../../lib/deleteLibraryEpisode";
import { retireEpisodeVocabulary } from "../../lib/reviewRetirement";
import { nativeEpisodeDownloads } from "../../lib/episodeDownloads";
import ReadingDialog from "../ReadingDialog";
import Icon from "../Icon";
import { toSaviError, type SaviError } from "../../lib/saviError";
import { api as cloudApi, daemonApi as api, drive } from "../../lib/instances";
import FaultNotice from "../FaultNotice";

/** Delete an episode's local files.
 *
 *  Deliberately understated — an icon that only commits on a second, explicit
 *  click. Destructive and irreversible (deliverable, sidecar, recap and the
 *  whole take store), so it must not sit one stray tap away from a list people
 *  scroll; but it also must exist, because a mis-captured or duplicated
 *  episode is otherwise stuck in the library forever.
 *
 */
export function DeleteEpisodeButton({
  recordingTitle,
  removeOffline,
  episode,
  driveCopy,
  onDeleted,
}: {
  recordingTitle: string;
  removeOffline?: () => Promise<void>;
  episode: LibraryEpisode;
  /** The synced twin, if this episode has one — deleted alongside the local
   *  copy, since leaving it would make the row reappear from the cloud. */
  driveCopy?: DriveEpisode;
  /** Passes back the capture id actually removed, so the caller can drop the
   *  Drive row too — a Drive-sourced `LibraryEpisode` and its `DriveEpisode`
   *  are two different objects, and only the latter is in `driveEps`. */
  onDeleted(removedCaptureId?: string): void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);

  if (!armed) {
    return (
      <button
        className="episode-delete"
        aria-label={
          driveCopy
            ? `Delete ${episode.title} from this device and Google Drive`
            : `Delete ${episode.title} from this device`
        }
        title={
          driveCopy
            ? "Delete here and from Google Drive"
            : "Delete from this device"
        }
        onClick={() => setArmed(true)}
      >
        <Icon name="trash" />
        {driveCopy ? "Remove here and from Google Drive" : "Remove recording"}
      </button>
    );
  }

  const close = () => {
    if (busy) return;
    setError(null);
    setArmed(false);
  };
  return (
    <ReadingDialog
      title="Remove recording"
      onClose={close}
      footer={
        <div className="coast-removal">
          <button
            className="episode-delete confirm"
            disabled={busy}
            aria-label={`Confirm deleting ${episode.title}`}
            onClick={() => {
              if (busy) return;
              setError(null);
              setBusy(true);
              void (async () => {
                try {
                  const owner = accountSubject(cloudApi.token);
                  await retireEpisodeVocabulary(episode);
                  await deleteLibraryEpisode(episode, driveCopy, {
                    daemon: api,
                    drive,
                    downloads: nativeEpisodeDownloads(),
                    check: () => {
                      if (accountSubject(cloudApi.token) !== owner)
                        throw Error("Account changed during deletion");
                    },
                  });
                  onDeleted(
                    driveCopy?.captureId ?? episode.captureId ?? undefined,
                  );
                } catch (e: unknown) {
                  setBusy(false);
                  // Retry after the current capture finishes on 409.
                  setError(
                    toSaviError(e, {
                      component: "ui.episodeList",
                      code: "delete_failed",
                    }),
                  );
                }
              })();
            }}
          >
            {busy
              ? "Removing…"
              : driveCopy
                ? "Remove here and from Google Drive"
                : "Remove from this device"}
          </button>
          <button disabled={busy} onClick={close}>
            Cancel
          </button>
        </div>
      }
    >
      <div className="coast-removal-label" data-coast-art="">
        <EpisodeCover episode={episode} />
        <TitleAndDescription
          as="div"
          title={recordingTitle}
          description={
            recordingTitle !== displayTitle(episode)
              ? displayTitle(episode)
              : undefined
          }
        />
      </div>
      <p className="coast-removal-warning">
        <Icon name="warning" size={18} />
        {driveCopy
          ? "This removes local audio, transcripts and captures " +
            "and moves the Google Drive copy to trash."
          : "The audio, transcript and every capture will be " +
            "deleted from this device."}
      </p>
      {removeOffline && (
        <button
          className="coast-sheet-row"
          disabled={busy}
          onClick={async () => {
            if (busy) return;
            setError(null);
            setBusy(true);
            try {
              await removeOffline();
              setArmed(false);
            } catch (e) {
              setError(
                toSaviError(e, {
                  component: "ui.episodeList",
                  code: "download_remove_failed",
                }),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <Icon name="download" />
          <span>
            Only remove the download
            <small>Keep this recording in the library.</small>
          </span>
        </button>
      )}
      {error && (
        <div role="alert">
          <FaultNotice fault={error} />
        </div>
      )}
    </ReadingDialog>
  );
}
