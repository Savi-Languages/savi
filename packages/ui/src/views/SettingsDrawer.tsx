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
/** Default gloss-decision threshold (SV-20): gloss a word when its reviewer
 *  proficiency is below this. Mirrors the extension/cloud default. */
const DEFAULT_GLOSS_THRESHOLD = 0.8;

export default function SettingsDrawer({ open, onClose, onSignOut, openExternal }: Props) {
  const [queued, setQueued] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [glossThreshold, setGlossThreshold] = useState(DEFAULT_GLOSS_THRESHOLD);
  // App-wide language mode — filters words, episodes, everything.
  const lang = useAppLang();
  // A stored value may predate the fixed list (or be hand-edited) — keep it
  // selectable instead of silently snapping to another language.
  const langOptions = LANGS.includes(lang) ? LANGS : [lang, ...LANGS];

  useEffect(() => {
    if (!open) return;
    setStatus(null);
    void queue.count().then(setQueued);
    // Roaming SV-20 gloss threshold (LWW KV) — best-effort read.
    api
      .getSettings()
      .then((res) => {
        const value = res.settings?.["review"]?.value as { glossThreshold?: unknown } | undefined;
        const raw = value?.glossThreshold;
        if (typeof raw === "number" && raw > 0 && raw < 1) setGlossThreshold(raw);
      })
      .catch(() => {});
  }, [open]);

  const saveGlossThreshold = (value: number) => {
    const clamped = Math.min(0.95, Math.max(0.5, value));
    setGlossThreshold(clamped);
    void api.putSetting("review.glossThreshold", clamped, Date.now()).catch(() => {});
  };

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

        <div className="field">
          <label htmlFor="savi-gloss-threshold">
            Gloss words below {Math.round(glossThreshold * 100)}% recall
          </label>
          <input
            id="savi-gloss-threshold"
            type="range"
            min={0.5}
            max={0.95}
            step={0.05}
            value={glossThreshold}
            onChange={(e) => saveGlossThreshold(Number(e.target.value))}
            aria-label="Gloss threshold"
          />
          <p className="field-hint">
            Subtitles show a translation label for words the reviewer estimates you'd
            recall less confidently than this. Lower = fewer labels, more retrieval
            practice.
          </p>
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
