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

// Settings as a first-class page rather than a bottom sheet (SV-22). The old
// manual "Server URL / Access token" fields stay gone — the desktop
// auto-configures its daemon at boot, web has no daemon yet, and a hand-edited
// token was a foot-gun. DriveSyncSection is reused verbatim; it brings its own
// styles.css classes.
export default function SettingsPage({ onSignOut, openExternal }: Props) {
  const [queued, setQueued] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  // App-wide language mode — filters words, episodes, everything.
  const lang = useAppLang();
  // A stored value may predate the fixed list (or be hand-edited) — keep it
  // selectable instead of silently snapping to another language.
  const langOptions = LANGS.includes(lang) ? LANGS : [lang, ...LANGS];

  useEffect(() => {
    void queue.count().then(setQueued);
  }, []);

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
