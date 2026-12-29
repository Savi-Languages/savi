import type { SaviError } from "../lib/saviError";
import { DriveConfirmationActions } from "./DriveConfirmationActions";
import FaultNotice from "./FaultNotice";
import Icon from "./Icon";
import LoadingLabel from "./LoadingLabel";
import ReadingDialog from "./ReadingDialog";

function onlineOnly(count: number) {
  return count + (count === 1 ? " recording" : " recordings") + " online only";
}

export function DriveDisconnectDialog({
  busy,
  canPreserve,
  disconnecting,
  episodeCount,
  error,
  savedCount,
  restoreProgress,
  openDisconnectPrompt,
  cancelDisconnect,
  disconnectOnly,
  downloadAndDisconnect,
}: {
  busy: boolean;
  canPreserve: boolean;
  disconnecting: boolean;
  episodeCount: number | null;
  error: SaviError | null;
  savedCount: number | null;
  restoreProgress: { done: number; total: number } | null;
  openDisconnectPrompt(): void;
  cancelDisconnect(): void;
  disconnectOnly(): void;
  downloadAndDisconnect(): void;
}) {
  return (
    <ReadingDialog
      title="Disconnect Drive"
      onClose={() => {
        if (!busy) cancelDisconnect();
      }}
    >
      <div className="drive-disconnect drive-actions">
        {error && <FaultNotice fault={error} />}
        {!canPreserve || episodeCount === 0 ? (
          <>
            {!canPreserve ? (
              <p>
                Your episodes stay in your Google Drive, but Soak loses access
                to them here after disconnecting. Reconnect on your desktop to
                download them back.
              </p>
            ) : (
              <p>No synced episodes to download. Disconnect Google Drive?</p>
            )}
            <DriveConfirmationActions
              disabled={busy}
              onConfirm={disconnectOnly}
              onDismiss={cancelDisconnect}
              confirmLabel={
                disconnecting ? (
                  <LoadingLabel>Disconnecting…</LoadingLabel>
                ) : (
                  "Disconnect"
                )
              }
              dismissLabel="Cancel"
            />
          </>
        ) : episodeCount === null ? (
          <div>
            <p className="drawer-status">
              {error ? (
                "Your library could not be checked."
              ) : (
                <LoadingLabel>Checking your synced library…</LoadingLabel>
              )}
            </p>
            {error && (
              <button className="linklike" onClick={openDisconnectPrompt}>
                Retry
              </button>
            )}
            <button
              className="linklike"
              disabled={busy}
              onClick={cancelDisconnect}
            >
              Cancel
            </button>
          </div>
        ) : (
          <>
            <p>
              Recordings stay in Drive. Soak loses access to them here.
              Downloaded episodes stay available.
            </p>
            <section className="drive-inventory">
              {savedCount === null ? (
                <strong>
                  {episodeCount} synced recording
                  {episodeCount === 1 ? "" : "s"}
                </strong>
              ) : (
                <strong>
                  {savedCount === episodeCount
                    ? "All recordings saved here"
                    : onlineOnly(episodeCount - savedCount)}
                </strong>
              )}
              <p>
                {savedCount === episodeCount
                  ? "Verify saved copies before disconnecting?"
                  : "Download these before disconnecting?"}
              </p>
              {savedCount !== null && !restoreProgress && (
                <>
                  <progress
                    aria-label="Saved on this device"
                    value={savedCount}
                    max={episodeCount}
                  />
                  <small>
                    {savedCount} of {episodeCount} saved
                  </small>
                </>
              )}
            </section>
            {restoreProgress && (
              <div className="drawer-status">
                <span>
                  Downloaded {restoreProgress.done} of {restoreProgress.total}
                </span>
                <progress
                  aria-label="Downloading recordings"
                  value={restoreProgress.done}
                  max={restoreProgress.total || 1}
                />
              </div>
            )}
            <button
              className="primary-btn"
              disabled={busy}
              onClick={downloadAndDisconnect}
            >
              {disconnecting ? (
                <LoadingLabel>Downloading…</LoadingLabel>
              ) : (
                <>
                  <Icon name="download" size={18} />
                  {savedCount === episodeCount
                    ? "Verify & disconnect"
                    : "Download & disconnect"}
                </>
              )}
            </button>
            <DriveConfirmationActions
              disabled={busy}
              onConfirm={disconnectOnly}
              onDismiss={cancelDisconnect}
              confirmLabel="Disconnect anyway"
              dismissLabel="Cancel"
            />
          </>
        )}
      </div>
    </ReadingDialog>
  );
}
