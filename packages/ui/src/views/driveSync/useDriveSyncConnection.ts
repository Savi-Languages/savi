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
import { toSaviError } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import { vaultSegments } from "../../lib/drive";
import { accountSubject } from "../../lib/accountSubject";
import {
  updateAudioSync,
  useAudioSync,
  useAudioSyncLoadFailed,
  useAudioSyncLoaded,
} from "../../lib/audioSyncSettings";
import {
  assembleDriveEpisodes,
  type DriveEpisode,
} from "../../lib/driveLibrary";
import { useDriveSyncStatus } from "../../lib/driveSyncStatus";
import { bumpLibrary } from "../../lib/libraryRevision";
import { api, daemonApi, drive } from "../../lib/instances";
import {
  nativeEpisodeDownloads,
  preserveDriveEpisodes,
} from "../../lib/episodeDownloads";
import { restoreEpisodeFromDrive } from "../../lib/restoreFromDrive";
import type { DriveStatus } from "../../lib/types";

type Busy =
  | null
  | "checking"
  | "connecting"
  | "confirming"
  | "saving"
  | "disconnecting"
  | "toggling";

export function useDriveSyncConnection(openExternal: (url: string) => void) {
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
  return {
    settings,
    settingsLoaded,
    settingsLoadFailed,
    syncStatus,
    daemonAvailable,
    connection: {
      connected,
      pending,
      status,
      connecting,
      connect,
      awaitingBrowser,
      refreshStatus,
      onConfirm,
      disconnectOnly,
    },
    operation: { busy, error, setError, notice, onToggle },
    vault: {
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
    },
    disconnect: {
      disconnectPrompt,
      canPreserve,
      driveEpisodes,
      savedCount,
      restoreProgress,
      openDisconnectPrompt,
      cancelDisconnect,
      downloadAndDisconnect,
    },
  };
}
