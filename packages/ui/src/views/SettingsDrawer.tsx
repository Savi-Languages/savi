import { useEffect, useState } from "react";
import { LANGS, setAppLang, useAppLang } from "../lib/appLang";
import { api, daemonApi, queue } from "../lib/instances";
import DriveSyncSection from "./DriveSyncSection";

interface Props {
  open: boolean;
  onClose(): void;
  /** When provided (the web/desktop hosts pass it), render a sign-out action. */
  onSignOut?(): void;
  /** Open a URL in the system browser (Drive OAuth consent). Desktop passes the
   *  Tauri opener; defaults to window.open. */
  openExternal?(url: string): void;
}

function defaultOpenExternal(url: string): void {
  if (typeof window !== "undefined") window.open(url, "_blank", "noopener");
}

// Settings: offline-queue status + sign-out. The old manual "Server URL /
// Access token" fields (the LAN phone-pairing flow) are gone — the desktop
// auto-configures its daemon connection at boot, web has no daemon yet, and a
// hand-edited token was a foot-gun. A pairing flow returns with the phone PR.
export default function SettingsDrawer({ open, onClose, onSignOut, openExternal }: Props) {
  const [queued, setQueued] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  // App-wide language mode — filters words, episodes, everything.
  const lang = useAppLang();
  // A stored value may predate the fixed list (or be hand-edited) — keep it
  // selectable instead of silently snapping to another language.
  const langOptions = LANGS.includes(lang) ? LANGS : [lang, ...LANGS];

  useEffect(() => {
    if (!open) return;
    setStatus(null);
    void queue.count().then(setQueued);
  }, [open]);

  if (!open) return null;

  const syncNow = async () => {
    setStatus("Syncing…");
    try {
      const result = await queue.drain(api, daemonApi);
      setQueued(result.remaining);
      setStatus(
        result.remaining === 0
          ? `Synced ${result.posted} event${result.posted === 1 ? "" : "s"}.`
          : `Sent ${result.posted}, ${result.remaining} still queued (backend unreachable?).`,
      );
    } catch {
      setStatus("Sync failed — a backend is unreachable.");
    }
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="drawer" role="dialog" aria-label="Settings">
        <h2 className="drawer-title">Settings</h2>

        <div className="field">
          <label htmlFor="savi-lang">Learning language</label>
          <select
            id="savi-lang"
            className="lang-select"
            value={lang}
            onChange={(e) => setAppLang(e.target.value, api)}
          >
            {langOptions.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>

        <div className="row-between">
          <span>
            {queued} event{queued === 1 ? "" : "s"} queued offline
          </span>
          <button className="linklike" onClick={() => void syncNow()}>
            Sync now
          </button>
        </div>

        {status && <p className="drawer-status">{status}</p>}

        <DriveSyncSection openExternal={openExternal ?? defaultOpenExternal} />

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
