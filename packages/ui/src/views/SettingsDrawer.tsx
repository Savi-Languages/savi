import { useEffect, useState } from "react";
import { api, daemonApi, queue } from "../lib/instances";

interface Props {
  open: boolean;
  onClose(): void;
  /** When provided (the web/desktop hosts pass it), render a sign-out action. */
  onSignOut?(): void;
}

export default function SettingsDrawer({ open, onClose, onSignOut }: Props) {
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [queued, setQueued] = useState(0);
  const [status, setStatus] = useState<string | null>(null);

  // The Server URL / Access token configure the local DAEMON connection (the
  // re-listen source + the LAN-pairing target); words always come from the cloud.
  useEffect(() => {
    if (!open) return;
    setBaseUrl(daemonApi.baseUrl);
    setToken(daemonApi.token ?? "");
    setStatus(null);
    void queue.count().then(setQueued);
  }, [open]);

  if (!open) return null;

  const save = () => {
    daemonApi.setBaseUrl(baseUrl);
    daemonApi.setToken(token);
    setStatus("Saved.");
  };

  const syncNow = async () => {
    setStatus("Syncing…");
    try {
      const result = await queue.drain(api, daemonApi);
      setQueued(result.remaining);
      setStatus(
        result.remaining === 0
          ? `Synced ${result.posted} event${result.posted === 1 ? "" : "s"}.`
          : `Sent ${result.posted}, ${result.remaining} still queued (daemon unreachable?).`,
      );
    } catch {
      setStatus("Sync failed — check the server URL.");
    }
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="drawer" role="dialog" aria-label="Settings">
        <h2 className="drawer-title">Settings</h2>

        <div className="field">
          <label htmlFor="savi-base-url">Server URL</label>
          <input
            id="savi-base-url"
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https://savi-mac.local:8443"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="savi-token">Access token</label>
          <input
            id="savi-token"
            type="text"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="bearer token from the desktop app"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </div>

        <button className="primary-btn" onClick={save}>
          Save
        </button>

        <div className="row-between">
          <span>
            {queued} event{queued === 1 ? "" : "s"} queued offline
          </span>
          <button className="linklike" onClick={() => void syncNow()}>
            Sync now
          </button>
        </div>

        {status && <p className="drawer-status">{status}</p>}

        {onSignOut && (
          <button className="linklike" onClick={onSignOut}>
            Sign out
          </button>
        )}

        <button className="linklike drawer-close" onClick={onClose}>
          Close
        </button>
      </div>
    </>
  );
}
