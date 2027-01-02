import { useDriveSyncConnection } from "./driveSync/useDriveSyncConnection";
import { SheetAction } from "./SheetAction";
import { DriveDisconnectDialog } from "./DriveDisconnectDialog";
import { DriveConfirmationActions } from "./DriveConfirmationActions";
import { DefinitionList } from "./DefinitionRow";
import type { ReactNode } from "react";
import ReadingDialog from "./ReadingDialog";
import CoastInlet from "./CoastInlet";
import PreferenceSwitch from "./PreferenceSwitch";
import "../coast/drive.css";
import LoadingLabel from "./LoadingLabel";
// The "Sync audio to Google Drive" settings section. Drives the whole link
// lifecycle: connect (consent opens in the SYSTEM browser — Google blocks
// embedded webviews) → confirm the shown Google account (CSRF defense) →
// choose a vault folder. Audio bytes go client → the user's own Drive; this UI
// only manages the credential + config.

import { useState } from "react";
import { useDriveSyncStatus } from "../lib/driveSyncStatus";

import { api } from "../lib/instances";
import Icon from "./Icon";
import FaultNotice from "./FaultNotice";

interface Props {
  transcriptState?: string;
  privacy?: ReactNode;
  /** Open a URL in the system browser. Desktop injects the Tauri opener; web
   *  falls back to window.open. */
  openExternal(url: string): void;
}

/** A one-line description of what the desktop upload loop is doing. */
function syncStatusText(s: ReturnType<typeof useDriveSyncStatus>): string {
  if (s.note) return s.note;
  // The migration is a one-off that touches every synced file, so it outranks
  // the routine sync chatter while it is happening.
  if (s.fragmentMigration === "running") {
    return "Upgrading synced audio so review clips load instantly…";
  }
  if (s.fragmentFailed > 0) {
    return (
      `Audio upgrade incomplete — ${s.fragmentFailed} ` +
      `file${s.fragmentFailed === 1 ? "" : "s"} will retry on the next ` +
      `launch.`
    );
  }
  if (s.active) return "Syncing…";
  if (s.waiting > 0) {
    return (
      `${s.waiting} episode${s.waiting === 1 ? "" : "s"} waiting — new ` +
      `recordings sync about 10 minutes after you finish capturing.`
    );
  }
  // Uploaded and verified, but the local copies stayed: those episodes have a
  // DISABLED take, which the cloud deliverable cannot express. Said out loud
  // because otherwise the cycle reports nothing at all and the disk never
  // shrinks — the user's only clue would be reading the source.
  if (s.keptLocal > 0) {
    return (
      `Library synced to your Drive. ${s.keptLocal} ` +
      `episode${s.keptLocal === 1 ? "" : "s"} kept on this computer too — ` +
      `they have a take switched off, and that choice lives only here. ` +
      `Delete one from the re-listen list to reclaim its space.`
    );
  }
  if (s.lastUploadedAtMs) {
    return s.fragmentMigration === "done"
      ? "Library synced to your Drive. Audio upgraded for instant review clips."
      : "Library synced to your Drive.";
  }
  if (s.fragmentMigration === "done")
    return "Audio upgraded for instant review clips.";
  return (
    "Watching for new episodes to sync (they upload ~10 min after " +
    "capture)."
  );
}

export default function DriveSyncSection({
  openExternal,
  transcriptState,
  privacy,
}: Props) {
  const [showPrivacy, setShowPrivacy] = useState(false);
  const {
    settings,
    settingsLoaded,
    settingsLoadFailed,
    syncStatus,
    daemonAvailable,
    connection,
    operation,
    vault,
    disconnect,
  } = useDriveSyncConnection(openExternal);
  const {
    connected,
    pending,
    status,
    connecting,
    connect,
    awaitingBrowser,
    refreshStatus,
    onConfirm,
    disconnectOnly,
  } = connection;
  const { busy, error, setError, notice, onToggle } = operation;
  const {
    vaultUnknown,
    hasVault,
    vaultDraft,
    setVaultDraft,
    setFolderCheck,
    editFolder,
    folder,
    validFolder,
    checkFolder,
    folderCheck,
    canSaveVault,
    onSaveVault,
  } = vault;
  const {
    disconnectPrompt,
    canPreserve,
    driveEpisodes,
    savedCount,
    restoreProgress,
    openDisconnectPrompt,
    cancelDisconnect,
    downloadAndDisconnect,
  } = disconnect;

  return (
    <div className="field drive-sync">
      {!connected && !pending ? (
        <section className="drive-start">
          <div className="inlet-panel service-intro">
            <CoastInlet subject="cloud" />
            <span>
              Listen offline
              <small>Bring your recordings from Google Drive.</small>
            </span>
          </div>
          <button
            className="coast-sheet-done"
            disabled={
              busy !== null ||
              !settingsLoaded ||
              settingsLoadFailed ||
              awaitingBrowser ||
              !status
            }
            onClick={() => connect(true)}
          >
            <Icon name="cloud" size={18} />
            Connect Google Drive
          </button>
        </section>
      ) : (
        <PreferenceSwitch
          className="settings-toggle drive-switch"
          inputId="drive-sync-toggle"
          role="checkbox"
          checked={settings.enabled}
          disabled={busy !== null || vaultUnknown || !connected}
          onChange={onToggle}
        >
          <span>Sync audio to Google Drive</span>
        </PreferenceSwitch>
      )}
      <p className="drive-explain">
        <Icon name="cloud" size={18} />
        <span>
          Soak uploads recordings to your Drive, then removes the original local
          copy. Downloaded copies remain available offline.
        </span>
      </p>
      {connecting && (
        <ReadingDialog title="Connect Drive" onClose={() => connect(false)}>
          <div className="drive-actions drive-consent">
            <Icon name="cloud" />
            <p>Approve Drive access in your browser.</p>
            <p>
              Check the Google account before confirming. Soak will use a folder
              in your Drive for recordings.
            </p>
            <button
              className="coast-sheet-done"
              onClick={() => {
                connect(false);
                onToggle(true);
              }}
            >
              <Icon name="forward" size={17} />
              Continue in browser
            </button>
            <button onClick={() => connect(false)}>Cancel</button>
          </div>
        </ReadingDialog>
      )}
      {!status && error && (
        <button onClick={() => void refreshStatus()}>Retry connection</button>
      )}
      {busy === "connecting" && (
        <p className="drawer-status" role="status">
          <LoadingLabel>Opening Google…</LoadingLabel>
        </p>
      )}
      {awaitingBrowser && (
        <p className="drawer-status">
          Waiting for you to approve access in your browser…{" "}
          <button className="linklike" onClick={() => void refreshStatus()}>
            Check again
          </button>
        </p>
      )}

      {pending && (
        <div className="drive-pending">
          <p>
            Connect this Google account?{" "}
            <strong>{status?.googleEmail ?? "unknown account"}</strong>
          </p>
          <DriveConfirmationActions
            disabled={busy !== null}
            onConfirm={onConfirm}
            onDismiss={disconnectOnly}
            confirmLabel={
              busy === "confirming" ? (
                <LoadingLabel>Confirming…</LoadingLabel>
              ) : (
                "Yes, connect"
              )
            }
            dismissLabel="Not my account"
          />
        </div>
      )}

      {connected && (
        <div className="drive-connected">
          <p className="hint">
            Connected as{" "}
            <strong>{status?.googleEmail ?? "your Google account"}</strong>
          </p>

          {vaultUnknown ? (
            <p className="hint" role="status">
              {settingsLoadFailed ? (
                "Couldn’t reach the cloud to check your vault folder — it " +
                "is left alone rather than reset. Reopen Settings once " +
                "you’re back online."
              ) : (
                <LoadingLabel>Checking your vault folder…</LoadingLabel>
              )}
            </p>
          ) : (
            <>
              <SheetAction
                icon="folder"
                detail={
                  hasVault
                    ? settings.vaultPath
                    : "Choose a folder to start syncing"
                }
                onClick={() => {
                  setVaultDraft(hasVault ? settings.vaultPath : "Soak");
                  setFolderCheck(undefined);
                  editFolder(true);
                }}
              >
                Recording folder
              </SheetAction>
              {folder && (
                <ReadingDialog
                  title="Recording folder"
                  onClose={() => {
                    if (!busy) editFolder(false);
                  }}
                >
                  <div className="drive-actions">
                    <p>
                      {hasVault
                        ? "Only new recordings use this folder."
                        : "Pick a folder in your Google Drive. " +
                          "Sync waits until you confirm a location."}
                    </p>
                    <label>
                      Folder name
                      <input
                        id="drive-vault"
                        value={vaultDraft}
                        disabled={busy !== null}
                        onChange={(e) => {
                          setVaultDraft(e.target.value);
                          setFolderCheck(undefined);
                          setError(null);
                        }}
                      />
                    </label>
                    <SheetAction
                      icon="folder"
                      disabled={!validFolder || busy !== null}
                      onClick={checkFolder}
                      detailIsStatus
                      detail={
                        !validFolder
                          ? "Enter a folder name. Avoid . or .. on their own."
                          : busy === "checking"
                            ? "Checking access…"
                            : folderCheck === "available"
                              ? "Soak can add recordings here."
                              : folderCheck === "missing"
                                ? "No accessible match. " +
                                  "Save to create a folder."
                                : folderCheck === "readonly"
                                  ? "Read-only. Choose another folder."
                                  : folderCheck === "unknown"
                                    ? "Folder found. Write " +
                                      "access is unconfirmed."
                                    : "Verify access"
                      }
                    >
                      Check folder
                    </SheetAction>
                    <PreferenceSwitch
                      className="settings-toggle coast-vault-pause"
                      role="checkbox"
                      checked={!settings.enabled}
                      disabled={busy !== null}
                      onChange={(paused) => onToggle(!paused)}
                    >
                      <span>Pause sync while changing folders</span>
                    </PreferenceSwitch>
                    {!settings.enabled && (
                      <p role="status">
                        Sync stays paused if you close without saving.
                      </p>
                    )}
                    {error && <FaultNotice fault={error} />}
                    <button
                      className="coast-sheet-done"
                      disabled={!canSaveVault || busy !== null}
                      onClick={onSaveVault}
                    >
                      {busy !== "saving" && <Icon name="check" size={17} />}
                      {busy === "saving"
                        ? "Saving…"
                        : settings.enabled
                          ? "Save folder"
                          : "Save folder and enable sync"}
                    </button>
                  </div>
                </ReadingDialog>
              )}
            </>
          )}
          {/* What the upload loop is doing (desktop only — the loop runs
              there). */}
          {daemonAvailable && hasVault && !disconnectPrompt && (
            <p className="hint">
              {syncStatus.active ||
              syncStatus.fragmentMigration === "running" ? (
                <LoadingLabel>{syncStatusText(syncStatus)}</LoadingLabel>
              ) : (
                syncStatusText(syncStatus)
              )}
            </p>
          )}

          {disconnectPrompt ? (
            <DriveDisconnectDialog
              busy={busy !== null}
              canPreserve={canPreserve}
              disconnecting={busy === "disconnecting"}
              episodeCount={driveEpisodes?.length ?? null}
              error={error}
              savedCount={savedCount}
              restoreProgress={restoreProgress}
              openDisconnectPrompt={openDisconnectPrompt}
              cancelDisconnect={cancelDisconnect}
              disconnectOnly={disconnectOnly}
              downloadAndDisconnect={downloadAndDisconnect}
            />
          ) : (
            <button
              className="linklike"
              disabled={busy !== null}
              onClick={openDisconnectPrompt}
            >
              Disconnect Google Drive
            </button>
          )}
        </div>
      )}

      {privacy && !pending && (
        <section className="drive-summary">
          <h3>What syncs</h3>
          <DefinitionList
            items={{
              "Recording audio":
                !status || !settingsLoaded || settingsLoadFailed
                  ? "Check connection"
                  : !connected
                    ? "Local"
                    : !settings.enabled
                      ? "Paused"
                      : hasVault
                        ? "Google Drive"
                        : "Choose folder",
              "Transcript text": transcriptState,
              Positions: api.token ? "Account" : "Local",
            }}
          />
          <button
            type="button"
            className="coast-sheet-row"
            aria-haspopup="dialog"
            onClick={() => setShowPrivacy(true)}
          >
            <Icon name="settings" />
            <span>Privacy and sync</span>
          </button>
          {showPrivacy && (
            <ReadingDialog
              title="Privacy and sync"
              onClose={() => setShowPrivacy(false)}
            >
              {privacy}
            </ReadingDialog>
          )}
        </section>
      )}
      {notice && <p className="drawer-status success">{notice}</p>}
      {error && !disconnectPrompt && !folder && <FaultNotice fault={error} />}
    </div>
  );
}
