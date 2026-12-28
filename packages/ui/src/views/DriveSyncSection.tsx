import type { ReactNode } from "react";
import ReadingDialog from "./ReadingDialog";
import "../coast/drive.css";
import LoadingLabel from "./LoadingLabel";
// The "Sync audio to Google Drive" settings section. Drives the whole link
// lifecycle: connect (consent opens in the SYSTEM browser — Google blocks
// embedded webviews) → confirm the shown Google account (CSRF defense) →
// choose a vault folder. Audio bytes go client → the user's own Drive; this UI
// only manages the credential + config.

import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
} from "react";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { vaultSegments } from "../lib/drive";
import { accountSubject } from "../lib/accountSubject";
import {
  updateAudioSync,
  useAudioSync,
  useAudioSyncLoadFailed,
  useAudioSyncLoaded,
} from "../lib/audioSyncSettings";
import { assembleDriveEpisodes, type DriveEpisode } from "../lib/driveLibrary";
import { useDriveSyncStatus } from "../lib/driveSyncStatus";
import { bumpLibrary } from "../lib/libraryRevision";
import { api, daemonApi, drive } from "../lib/instances";
import {
  nativeEpisodeDownloads,
  preserveDriveEpisodes,
} from "../lib/episodeDownloads";
import { restoreEpisodeFromDrive } from "../lib/restoreFromDrive";
import type { DriveStatus } from "../lib/types";
import Icon from "./Icon";
import FaultNotice from "./FaultNotice";

function onlineOnly(count: number) {
  return count + (count === 1 ? " recording" : " recordings") + " online only";
}

interface Props {
  transcriptState?: string;
  privacy?: ReactNode;
  /** Open a URL in the system browser. Desktop injects the Tauri opener; web
   *  falls back to window.open. */
  openExternal(url: string): void;
}

type Busy =
  | null
  | "checking"
  | "connecting"
  | "confirming"
  | "saving"
  | "disconnecting"
  | "toggling";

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
  const settings = useAudioSync();
  const settingsLoaded = useAudioSyncLoaded();
  const settingsLoadFailed = useAudioSyncLoadFailed();
  const syncStatus = useDriveSyncStatus();
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [connecting, connect] = useState(false);
  const [folder, editFolder] = useState(false);
  const [vaultDraft, setVaultDraft] = useState(settings.vaultPath);
  // True from opening the consent URL until status becomes pending/connected.
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  const pollRef = useRef<number | null>(null);
  // Disconnect confirmation: episodes stay in Drive but the app loses access
  // after revoking, so offer to download them back to this device first.
  const [disconnectPrompt, setDisconnectPrompt] = useState(false);
  const [driveEpisodes, setDriveEpisodes] = useState<DriveEpisode[] | null>(
    null,
  );
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A daemon (local disk to restore onto) only exists on desktop.
  const daemonAvailable = daemonApi.hasBaseUrl;
  const downloads = nativeEpisodeDownloads();
  const canPreserve = daemonAvailable || Boolean(downloads?.list);
  const inventoryRequest = useRef(0);
  useEffect(
    () => () => {
      inventoryRequest.current++;
    },
    [],
  );
  // Synchronous re-entrancy guard: `busy` is React state and updates a tick
  // late, so a rapid double-click (or a click during an in-flight op) would
  // otherwise start a SECOND mutating op — which for vault creation raced in
  // Drive and created duplicate folders. This ref blocks that immediately.
  // AuthGate unmounts this screen before installing a different account.
  // Do not continue an operation with the next account's shared clients.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const opRef = useRef(false);

  const refreshStatus = useCallback(async (): Promise<DriveStatus | null> => {
    try {
      const s = await api.getDriveStatus();
      setStatus(s);
      if (s.connected || s.pendingConfirmation) setAwaitingBrowser(false);
      return s;
    } catch (e) {
      // 501 = broker not configured on this deployment: treat as unavailable.
      setStatus({ connected: false });
      setError(
        toSaviError(e, {
          component: "ui.driveSyncSection",
          code: "save_failed",
        }),
      );
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Adopt the saved vault path into the input (until the user edits it).
  useEffect(() => {
    setVaultDraft(settings.vaultPath);
  }, [settings.vaultPath]);

  // Poll while waiting for the browser consent to complete.
  useEffect(() => {
    if (!awaitingBrowser) return;
    const tick = async () => {
      const s = await refreshStatus();
      if (!mounted.current) return;
      if (s && (s.connected || s.pendingConfirmation))
        setAwaitingBrowser(false);
    };
    pollRef.current = window.setInterval(() => void tick(), 3000);
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, [awaitingBrowser, refreshStatus]);

  const connected = status?.connected === true;
  const pending = status?.pendingConfirmation === true;
  const hasVault = Boolean(settings.vaultFolderId);
  const trimmedDraft = vaultSegments(vaultDraft).join("/");
  const [folderCheck, setFolderCheck] =
    useState<Awaited<ReturnType<typeof drive.checkFolderPath>>>();
  const validFolder =
    trimmedDraft.length > 0 &&
    !vaultDraft.split("/").some((part) => [".", ".."].includes(part.trim()));

  // Savable when there's text AND it's either a first vault or a real change.
  const canSaveVault =
    validFolder &&
    folderCheck !== "readonly" &&
    (!settings.vaultFolderId || trimmedDraft !== settings.vaultPath);
  // Until the cloud row is in hand, `settings` is the DEFAULT — vaultFolderId
  // null — which looks exactly like "no vault has ever been set". Presenting
  // the setup form on that is what made the vault appear unconfigured on every
  // launch: the user obliges, and the confirm writes a fresh last-write-wins
  // row over the one that was already there. Say "we don't know yet" instead.
  const vaultUnknown = !settingsLoaded || settingsLoadFailed;

  /** Run a mutating op at most once at a time (see `opRef`), routing failures
   *  to the error line and always clearing `busy`. */
  const runOp = useCallback(
    async (kind: Busy, fn: () => Promise<void>): Promise<void> => {
      if (!mounted.current || opRef.current) return;
      opRef.current = true;
      setBusy(kind);
      setError(null);
      setNotice(null);
      try {
        await fn();
      } catch (e) {
        setError(
          toSaviError(e, {
            component: "ui.driveSyncSection",
            code: "save_failed",
          }),
        );
      } finally {
        opRef.current = false;
        setBusy(null);
      }
    },
    [],
  );

  const onToggle = useCallback(
    (checked: boolean) =>
      void runOp("toggling", async () => {
        if (!checked) {
          // Keep the connection + vault so re-enabling is instant.
          await updateAudioSync(api, { enabled: false });
          if (!mounted.current) return;
          return;
        }
        if (connected) {
          // Already linked → just turn sync on (don't re-create the vault). If
          // no vault is set yet, the section below prompts for one.
          await updateAudioSync(api, { enabled: true });
          return;
        }
        // Not linked → start the OAuth dance; opens in the system browser.
        const { authUrl } = await api.startDriveOauth();
        if (!mounted.current) return;
        openExternal(authUrl);
        setAwaitingBrowser(true);
      }),
    [connected, openExternal, runOp],
  );

  const onConfirm = useCallback(
    () =>
      void runOp("confirming", async () => {
        await api.confirmDrive();
        if (!mounted.current) return;
        await refreshStatus();
        if (!mounted.current) return;
        // Turn sync on, but DON'T auto-create a vault — the user picks the
        // folder explicitly below (auto-creating here made a stray "Savi"
        // vault before they'd chosen their real one).
        await updateAudioSync(api, { enabled: true });
      }),
    [refreshStatus, runOp],
  );

  const checkFolder = () =>
    void runOp("checking", async () => {
      if (!validFolder || !connected) return;
      const owner = accountSubject(api.token);
      setFolderCheck(undefined);
      const result = await drive.checkFolderPath(trimmedDraft);
      if (!mounted.current) return;
      if (owner !== accountSubject(api.token))
        throw Error("Account changed. Reopen Drive settings.");
      setFolderCheck(result);
    });

  const onSaveVault = useCallback(
    () =>
      void runOp("saving", async () => {
        if (!connected || !canSaveVault) return;
        const path = trimmedDraft;
        const owner = accountSubject(api.token);
        const folderId = await drive.ensureFolderPath(path);
        if (!mounted.current) return;
        if (owner !== accountSubject(api.token))
          throw Error("Account changed. Reopen Drive settings.");
        await updateAudioSync(api, {
          enabled: true,
          vaultPath: path,
          vaultFolderId: folderId,
        });
        editFolder(false);
      }),
    [connected, canSaveVault, trimmedDraft, runOp],
  );

  // Forget the Drive token on our side. Called only after any restore has
  // finished. Keep the vault config (path + folder id) so a reconnect resumes
  // the SAME vault instead of creating a duplicate — the grant isn't revoked
  // (see the cloud's delete_drive), so the folder is still there to reuse.
  const finishDisconnect = useCallback(async () => {
    if (!mounted.current) return;
    const owner = accountSubject(api.token);
    await api.disconnectDrive();
    if (!mounted.current) return;
    if (accountSubject(api.token) !== owner)
      throw Error("Account changed during disconnect");
    drive.clearToken();
    await updateAudioSync(api, { enabled: false });
    if (!mounted.current) return;
    await refreshStatus();
    if (!mounted.current) return;
    setAwaitingBrowser(false);
    setDisconnectPrompt(false);
    setDriveEpisodes(null);
    setRestoreProgress(null);
  }, [refreshStatus]);

  const disconnectOnly = useCallback(
    () => void runOp("disconnecting", finishDisconnect),
    [finishDisconnect, runOp],
  );

  // Open the confirmation and (on desktop) load the synced library so we can
  // show a count and download it back.
  const openDisconnectPrompt = useCallback(() => {
    setError(null);
    setRestoreProgress(null);
    setDisconnectPrompt(true);
    setDriveEpisodes(null);
    setSavedCount(null);
    const owner = accountSubject(api.token);
    const request = ++inventoryRequest.current;
    if (canPreserve) {
      // Disconnect needs a fresh complete inventory, never an offline cache.
      drive
        .listSaviFiles()
        .then(assembleDriveEpisodes)
        .then(async (eps) => {
          if (!mounted.current || request !== inventoryRequest.current) return;
          if (owner !== accountSubject(api.token)) {
            setDisconnectPrompt(false);
            return;
          }
          setDriveEpisodes(eps);
          if (!eps.length) return;
          try {
            let count = 0;
            if (daemonAvailable) {
              const local = await daemonApi.getEpisodes();
              if (!mounted.current) return;
              const ids = new Set(local.episodes.map((e) => e.id));
              count = eps.filter((ep) => ids.has(ep.episodeId)).length;
            } else if (downloads?.list) {
              const local = await downloads.list();
              const ids = new Set(local.map((e) => e.captureId));
              count = eps.filter((ep) => ids.has(ep.captureId)).length;
            } else return;
            if (
              request === inventoryRequest.current &&
              owner === accountSubject(api.token)
            )
              setSavedCount(count);
          } catch {
            // Keep the synced total. Restore still verifies every file.
          }
        })
        .catch((error) => {
          if (request === inventoryRequest.current)
            setError(
              toSaviError(error, {
                component: "ui.driveSyncSection",
                code: "load_failed",
              }),
            );
        });
    }
  }, [canPreserve, daemonAvailable, downloads]);

  const cancelDisconnect = useCallback(() => {
    inventoryRequest.current++;
    setDisconnectPrompt(false);
    setDriveEpisodes(null);
    setRestoreProgress(null);
  }, []);

  // Download each synced episode back to local disk, THEN disconnect. If any
  // download fails we stop and keep the connection (never revoke access while
  // a restore is incomplete) — runOp routes the throw to the error line.
  const downloadAndDisconnect = useCallback(
    () =>
      void runOp("disconnecting", async () => {
        const owner = accountSubject(api.token);
        const check = () => {
          if (!mounted.current || accountSubject(api.token) !== owner)
            throw Error("Account changed during download");
        };
        if (driveEpisodes === null)
          throw Error("Check the synced library before downloading.");
        const eps = driveEpisodes;
        if (!daemonAvailable && downloads?.list) {
          await preserveDriveEpisodes(
            eps,
            downloads,
            finishDisconnect,
            setRestoreProgress,
            check,
          );
          bumpLibrary();
          setNotice(
            `Saved ${eps.length} recording${eps.length === 1 ? "" : "s"} on ` +
              `this device. You can keep listening after disconnecting.`,
          );
          return;
        }
        if (eps.length === 0) {
          await finishDisconnect();
          return;
        }
        // 1. Stop the upload loop FIRST — otherwise it could re-upload and
        //    re-delete a just-restored episode before we revoke (the restored
        //    deliverable has no take store, so it isn't quiescence-protected).
        await updateAudioSync(api, { enabled: false });
        if (!mounted.current) return;
        // 2. Download each episode back to local disk (token still valid).
        setRestoreProgress({ done: 0, total: eps.length });
        for (let i = 0; i < eps.length; i += 1) {
          check();
          await restoreEpisodeFromDrive(drive, daemonApi, eps[i], check);
          check();
          setRestoreProgress({ done: i + 1, total: eps.length });
        }
        // 3. VERIFY every episode is actually on disk before revoking Drive
        //    access — a silent restore failure must not lose them.
        const local = await daemonApi.getEpisodes();
        if (!mounted.current) return;
        const localIds = new Set(local.episodes.map((e) => e.id));
        const missing = eps.filter((e) => !localIds.has(e.episodeId));
        if (missing.length > 0) {
          throw new Error(
            `${missing.length} of ${eps.length} ` +
              `episode${eps.length === 1 ? "" : "s"} didn't download to ` +
              `this device — staying connected so nothing is lost. Please ` +
              `try again.`,
          );
        }
        bumpLibrary(); // restored episodes are local now → reload the list
        setNotice(
          `Downloaded ${eps.length} episode${eps.length === 1 ? "" : "s"} ` +
            `back to this device.`,
        );
        check();
        // 4. Now it's safe to revoke.
        await finishDisconnect();
      }),
    [driveEpisodes, finishDisconnect, runOp, daemonAvailable, downloads],
  );

  return (
    <div className="field drive-sync">
      {!connected && !pending ? (
        <section className="drive-start">
          <div>
            <Icon name="cloud" />
            <span>
              Connect your Drive<small>Listen on your other devices.</small>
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
        <label className="settings-toggle" htmlFor="drive-sync-toggle">
          <span>Sync audio to Google Drive</span>
          <input
            id="drive-sync-toggle"
            type="checkbox"
            checked={settings.enabled}
            disabled={busy !== null || vaultUnknown || !connected}
            onChange={(e) => onToggle(e.target.checked)}
          />
        </label>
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
          <div className="row-between">
            <button
              className="linklike"
              disabled={busy !== null}
              onClick={onConfirm}
            >
              {busy === "confirming" ? (
                <LoadingLabel>Confirming…</LoadingLabel>
              ) : (
                "Yes, connect"
              )}
            </button>
            <button
              className="linklike"
              disabled={busy !== null}
              onClick={disconnectOnly}
            >
              Not my account
            </button>
          </div>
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
              <button
                className="coast-sheet-row"
                onClick={() => {
                  setVaultDraft(hasVault ? settings.vaultPath : "Soak");
                  setFolderCheck(undefined);
                  editFolder(true);
                }}
              >
                <Icon name="folder" />
                <span>
                  Recording folder
                  <small>
                    {hasVault
                      ? settings.vaultPath
                      : "Choose a folder to start syncing"}
                  </small>
                </span>
              </button>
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
                    <button
                      type="button"
                      className="coast-sheet-row"
                      disabled={!validFolder || busy !== null}
                      onClick={checkFolder}
                    >
                      <Icon name="folder" />
                      <span>
                        Check folder
                        <small role="status">
                          {!validFolder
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
                                      : "Verify access"}
                        </small>
                      </span>
                    </button>
                    <label className="settings-toggle coast-vault-pause">
                      <span>Pause sync while changing folders</span>
                      <input
                        type="checkbox"
                        checked={!settings.enabled}
                        disabled={busy !== null}
                        onChange={(e) => onToggle(!e.target.checked)}
                      />
                    </label>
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
            <ReadingDialog
              title="Disconnect Drive"
              onClose={() => {
                if (!busy) cancelDisconnect();
              }}
            >
              <div className="drive-disconnect drive-actions">
                {error && <FaultNotice fault={error} />}
                {!canPreserve ? (
                  <>
                    <p>
                      Your episodes stay in your Google Drive, but Soak loses
                      access to them here after disconnecting. Reconnect on your
                      desktop to download them back.
                    </p>
                    <div className="row-between">
                      <button
                        className="linklike"
                        disabled={busy !== null}
                        onClick={disconnectOnly}
                      >
                        {busy === "disconnecting" ? (
                          <LoadingLabel>Disconnecting…</LoadingLabel>
                        ) : (
                          "Disconnect"
                        )}
                      </button>
                      <button
                        className="linklike"
                        disabled={busy !== null}
                        onClick={cancelDisconnect}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : driveEpisodes === null ? (
                  <div>
                    <p className="drawer-status">
                      {error ? (
                        "Your library could not be checked."
                      ) : (
                        <LoadingLabel>
                          Checking your synced library…
                        </LoadingLabel>
                      )}
                    </p>
                    {error && (
                      <button
                        className="linklike"
                        onClick={openDisconnectPrompt}
                      >
                        Retry
                      </button>
                    )}
                    <button
                      className="linklike"
                      disabled={busy !== null}
                      onClick={cancelDisconnect}
                    >
                      Cancel
                    </button>
                  </div>
                ) : driveEpisodes.length === 0 ? (
                  <>
                    <p>
                      No synced episodes to download. Disconnect Google Drive?
                    </p>
                    <div className="row-between">
                      <button
                        className="linklike"
                        disabled={busy !== null}
                        onClick={disconnectOnly}
                      >
                        {busy === "disconnecting" ? (
                          <LoadingLabel>Disconnecting…</LoadingLabel>
                        ) : (
                          "Disconnect"
                        )}
                      </button>
                      <button
                        className="linklike"
                        disabled={busy !== null}
                        onClick={cancelDisconnect}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p>
                      Recordings stay in Drive. Soak loses access to them here.
                      Downloaded episodes stay available.
                    </p>
                    <section className="drive-inventory">
                      {savedCount === null ? (
                        <strong>
                          {driveEpisodes.length} synced recording
                          {driveEpisodes.length === 1 ? "" : "s"}
                        </strong>
                      ) : (
                        <strong>
                          {savedCount === driveEpisodes.length
                            ? "All recordings saved here"
                            : onlineOnly(driveEpisodes.length - savedCount)}
                        </strong>
                      )}
                      <p>
                        {savedCount === driveEpisodes.length
                          ? "Verify saved copies before disconnecting?"
                          : "Download these before disconnecting?"}
                      </p>
                      {savedCount !== null && !restoreProgress && (
                        <>
                          <progress
                            aria-label="Saved on this device"
                            value={savedCount}
                            max={driveEpisodes.length}
                          />
                          <small>
                            {savedCount} of {driveEpisodes.length} saved
                          </small>
                        </>
                      )}
                    </section>
                    {restoreProgress && (
                      <div className="drawer-status">
                        <span>
                          Downloaded {restoreProgress.done} of{" "}
                          {restoreProgress.total}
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
                      disabled={busy !== null}
                      onClick={downloadAndDisconnect}
                    >
                      {busy === "disconnecting" ? (
                        <LoadingLabel>Downloading…</LoadingLabel>
                      ) : (
                        <>
                          <Icon name="download" size={18} />
                          {savedCount === driveEpisodes.length
                            ? "Verify & disconnect"
                            : "Download & disconnect"}
                        </>
                      )}
                    </button>
                    <div className="row-between">
                      <button
                        className="linklike"
                        disabled={busy !== null}
                        onClick={disconnectOnly}
                      >
                        Disconnect anyway
                      </button>
                      <button
                        className="linklike"
                        disabled={busy !== null}
                        onClick={cancelDisconnect}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </div>
            </ReadingDialog>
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
          <dl>
            <div>
              <dt>Recording audio</dt>
              <dd>
                {!status || !settingsLoaded || settingsLoadFailed
                  ? "Check connection"
                  : !connected
                    ? "Local"
                    : !settings.enabled
                      ? "Paused"
                      : hasVault
                        ? "Google Drive"
                        : "Choose folder"}
              </dd>
            </div>
            <div>
              <dt>Transcript text</dt>
              <dd>{transcriptState}</dd>
            </div>
            <div>
              <dt>Positions</dt>
              <dd>{api.token ? "Account" : "Local"}</dd>
            </div>
          </dl>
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
