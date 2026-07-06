// The "Sync audio to Google Drive" settings section. Drives the whole link
// lifecycle: connect (consent opens in the SYSTEM browser — Google blocks
// embedded webviews) → confirm the shown Google account (CSRF defense) →
// choose a vault folder → toggle sync on. Audio bytes go client → the user's
// own Drive; this UI only manages the credential + config.

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../lib/api";
import { updateAudioSync, useAudioSync, useAudioSyncLoaded } from "../lib/audioSyncSettings";
import { api, drive } from "../lib/instances";
import type { DriveStatus } from "../lib/types";

interface Props {
  /** Open a URL in the system browser. Desktop injects the Tauri opener; web
   *  falls back to window.open. */
  openExternal(url: string): void;
}

type Busy = null | "connecting" | "confirming" | "saving" | "disconnecting";

export default function DriveSyncSection({ openExternal }: Props) {
  const settings = useAudioSync();
  const settingsLoaded = useAudioSyncLoaded();
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [vaultDraft, setVaultDraft] = useState(settings.vaultPath);
  // True from opening the consent URL until status becomes pending/connected.
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  const pollRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async (): Promise<DriveStatus | null> => {
    try {
      const s = await api.getDriveStatus();
      setStatus(s);
      return s;
    } catch (e) {
      // 501 = broker not configured on this deployment: treat as unavailable.
      setStatus({ connected: false });
      setError(describeError(e));
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Keep the vault input in sync with the loaded setting (until the user edits).
  useEffect(() => {
    setVaultDraft(settings.vaultPath);
  }, [settings.vaultPath]);

  // Poll while waiting for the browser consent to complete.
  useEffect(() => {
    if (!awaitingBrowser) return;
    const tick = async () => {
      const s = await refreshStatus();
      if (s && (s.connected || s.pendingConfirmation)) setAwaitingBrowser(false);
    };
    pollRef.current = window.setInterval(() => void tick(), 3000);
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, [awaitingBrowser, refreshStatus]);

  const connected = status?.connected === true;
  const pending = status?.pendingConfirmation === true;

  /** Create the vault folder path and persist enabled + its folder id. */
  const enableWithVault = useCallback(async () => {
    setBusy("saving");
    try {
      const folderId = await drive.ensureFolderPath(vaultDraft.trim() || "Savi");
      await updateAudioSync(api, {
        enabled: true,
        vaultPath: vaultDraft.trim() || "Savi",
        vaultFolderId: folderId,
      });
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }, [vaultDraft]);

  const onToggle = useCallback(
    async (checked: boolean) => {
      setError(null);
      if (!checked) {
        setBusy("saving");
        try {
          await updateAudioSync(api, { enabled: false });
        } catch (e) {
          setError(describeError(e));
        } finally {
          setBusy(null);
        }
        return;
      }
      // Turning ON: connected → create vault + enable; otherwise start OAuth.
      if (connected) {
        await enableWithVault();
        return;
      }
      setBusy("connecting");
      try {
        const { authUrl } = await api.startDriveOauth();
        openExternal(authUrl);
        setAwaitingBrowser(true);
      } catch (e) {
        setError(describeError(e));
      } finally {
        setBusy(null);
      }
    },
    [connected, enableWithVault, openExternal],
  );

  const onConfirm = useCallback(async () => {
    setBusy("confirming");
    setError(null);
    try {
      await api.confirmDrive();
      await refreshStatus();
      await enableWithVault();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }, [enableWithVault, refreshStatus]);

  const onDisconnect = useCallback(async () => {
    setBusy("disconnecting");
    setError(null);
    try {
      await api.disconnectDrive();
      drive.clearToken();
      await updateAudioSync(api, { enabled: false, vaultFolderId: null });
      await refreshStatus();
      setAwaitingBrowser(false);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }, [refreshStatus]);

  const onSaveVault = useCallback(async () => {
    if (!connected) return;
    await enableWithVault();
  }, [connected, enableWithVault]);

  return (
    <div className="field drive-sync">
      <div className="row-between">
        <label htmlFor="drive-sync-toggle">Sync audio to Google Drive</label>
        <input
          id="drive-sync-toggle"
          type="checkbox"
          checked={settings.enabled}
          disabled={busy !== null || !settingsLoaded}
          onChange={(e) => void onToggle(e.target.checked)}
        />
      </div>
      <p className="hint">
        Your recordings upload to your own Google Drive; the local copy is deleted after upload,
        and you can play them back from any device.
      </p>

      {busy === "connecting" && <p className="drawer-status">Opening Google…</p>}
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
            <button className="linklike" disabled={busy !== null} onClick={() => void onConfirm()}>
              {busy === "confirming" ? "Confirming…" : "Yes, connect"}
            </button>
            <button className="linklike" disabled={busy !== null} onClick={() => void onDisconnect()}>
              Not my account
            </button>
          </div>
        </div>
      )}

      {connected && (
        <div className="drive-connected">
          <p className="hint">
            Connected as <strong>{status?.googleEmail ?? "your Google account"}</strong>
          </p>
          <label htmlFor="drive-vault">Vault folder</label>
          <input
            id="drive-vault"
            className="text-input"
            value={vaultDraft}
            placeholder="Savi"
            disabled={busy !== null}
            onChange={(e) => setVaultDraft(e.target.value)}
          />
          <p className="hint">
            Created in your Drive if it doesn’t exist. Nested paths are allowed (e.g.
            “Learning/Savi”). Savi only sees the folders it creates.
          </p>
          <div className="row-between">
            <button
              className="linklike"
              disabled={busy !== null || vaultDraft.trim() === settings.vaultPath}
              onClick={() => void onSaveVault()}
            >
              {busy === "saving" ? "Saving…" : "Save vault folder"}
            </button>
            <button className="linklike" disabled={busy !== null} onClick={() => void onDisconnect()}>
              {busy === "disconnecting" ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        </div>
      )}

      {error && <p className="drawer-status error">{error}</p>}
    </div>
  );
}
