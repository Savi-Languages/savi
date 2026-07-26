import { useEffect, useState } from "react";
import { LANGS, setAppLang, useAppLang } from "../lib/appLang";
import { api, daemonApi, queue } from "../lib/instances";
import DriveSyncSection from "./DriveSyncSection";
import PageHeader from "./PageHeader";

interface Props {
  /** When provided (the web/desktop hosts pass it), render a sign-out action. */
  onSignOut?(): void;
  /** Open a URL in the system browser (Drive OAuth consent). Desktop passes the
   *  Tauri opener; defaults to window.open. */
  openExternal?(url: string): void;
}

function defaultOpenExternal(url: string): void {
  if (typeof window !== "undefined") window.open(url, "_blank", "noopener");
}

/** Default gloss-decision threshold (SV-20): gloss a word when its reviewer
 *  proficiency is below this. Mirrors the extension/cloud default. */
const DEFAULT_GLOSS_THRESHOLD = 0.8;

// Settings as a first-class page rather than a bottom sheet (SV-22). The old
// manual "Server URL / Access token" fields stay gone — the desktop
// auto-configures its daemon at boot, web has no daemon yet, and a hand-edited
// token was a foot-gun. DriveSyncSection is reused verbatim; it brings its own
// styles.css classes.
export default function SettingsPage({ onSignOut, openExternal }: Props) {
  const [queued, setQueued] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [glossThreshold, setGlossThreshold] = useState(DEFAULT_GLOSS_THRESHOLD);
  const [deliberateApps, setDeliberateApps] = useState("");
  // App-wide language mode — filters words, episodes, everything.
  const lang = useAppLang();
  // A stored value may predate the fixed list (or be hand-edited) — keep it
  // selectable instead of silently snapping to another language.
  const langOptions = LANGS.includes(lang) ? LANGS : [lang, ...LANGS];

  useEffect(() => {
    void queue.count().then(setQueued);
    // Roaming SV-20 gloss threshold (LWW KV) — best-effort read.
    api
      .getSettings()
      .then((res) => {
        const value = res.settings?.["review"]?.value as { glossThreshold?: unknown } | undefined;
        const raw = value?.glossThreshold;
        if (typeof raw === "number" && raw > 0 && raw < 1) setGlossThreshold(raw);
        const engagement = res.settings?.["engagement"]?.value as
          | { deliberateApps?: unknown }
          | undefined;
        if (typeof engagement?.deliberateApps === "string") {
          setDeliberateApps(engagement.deliberateApps);
        }
      })
      .catch(() => {});
  }, []);

  const saveGlossThreshold = (value: number) => {
    const clamped = Math.min(0.95, Math.max(0.5, value));
    setGlossThreshold(clamped);
    void api.putSetting("review.glossThreshold", clamped, Date.now()).catch(() => {});
  };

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
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Settings" />

      <section className="flex flex-col gap-2">
        <label htmlFor="savi-lang" className="text-sm font-medium text-muted">
          Learning language
        </label>
        <select
          id="savi-lang"
          className="min-h-11 w-full max-w-56 rounded-[10px] border border-border bg-surface-2 px-3 text-text"
          value={lang}
          onChange={(e) => setAppLang(e.target.value, api)}
        >
          {langOptions.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
      </section>

      <section className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4">
        <label htmlFor="savi-gloss-threshold" className="text-sm font-medium">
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
          className="w-full max-w-sm accent-[var(--color-accent)]"
        />
        <p className="text-sm text-muted">
          Subtitles show a translation label for words the reviewer estimates you'd recall
          less confidently than this. Lower = fewer labels, more retrieval practice.
        </p>
      </section>

      <section className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4">
        <label htmlFor="savi-deliberate-apps" className="text-sm font-medium">
          Apps that count as deliberate practice
        </label>
        <input
          id="savi-deliberate-apps"
          type="text"
          value={deliberateApps}
          placeholder="com.rosettastone"
          onChange={(e) => setDeliberateApps(e.target.value)}
          // Written on blur, not per keystroke: this is a last-write-wins
          // roaming setting, and a PUT per character would race itself.
          onBlur={() =>
            void api
              .putSetting("engagement.deliberateApps", deliberateApps.trim(), Date.now())
              .catch(() => {})
          }
          className="min-h-11 w-full rounded-[10px] border border-border bg-surface-2 px-3 text-text"
        />
        <p className="text-sm text-muted">
          Comma-separated app ids. Audio Savi hears from these counts as focused practice
          rather than background listening — the system tap can't tell a drill from a
          playlist, so you name the difference. Applies to past sessions too.
        </p>
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface p-4">
        <span className="text-[15px]">
          {queued} event{queued === 1 ? "" : "s"} queued offline
        </span>
        <button
          className="min-h-11 rounded-[10px] border border-border px-4 text-accent hover:bg-surface-2"
          onClick={() => void syncNow()}
        >
          Sync now
        </button>
        {status && <p className="w-full text-sm text-muted">{status}</p>}
      </section>

      <section className="rounded-card border border-border bg-surface p-4">
        <DriveSyncSection openExternal={openExternal ?? defaultOpenExternal} />
      </section>

      {onSignOut && (
        <button
          className="min-h-11 self-start rounded-[10px] border border-border px-4 text-danger hover:bg-surface-2"
          onClick={onSignOut}
        >
          Sign out
        </button>
      )}
    </div>
  );
}
