import { accountSubject } from "../lib/accountSubject";
import TargetSettingsSection from "./TargetSettingsSection";
import { useEffect, useState } from "react";
import { LANGS, langName, setAppLang, useAppLang } from "../lib/appLang";
import {
  setCondensedPlayback,
  useCondensedPlayback,
} from "../lib/condensedPlayback";
import {
  setWordToolsPreference,
  useWordToolsPreference,
} from "../lib/wordToolsPreference";
import { api, daemonApi, queue } from "../lib/instances";
import NetflixImportSection from "./NetflixImportSection";
import AiProvidersSection from "./AiProvidersSection";
import ScenePracticeSection from "./ScenePracticeSection";
import ApiKeysSection from "./ApiKeysSection";
import DriveSyncSection from "./DriveSyncSection";
import PageHeader from "./PageHeader";
import {
  updateTranscriptSync,
  useTranscriptSync,
} from "../lib/transcriptSyncSettings";

interface Props {
  mobileCapture?: import("react").ReactNode;
  mobile?: boolean;
  /**
   * When provided (the web/desktop hosts pass it), render a sign-out action.
   */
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
export default function SettingsPage({
  onSignOut,
  openExternal,
  mobile,
  mobileCapture,
}: Props) {
  const [queued, setQueued] = useState(0);
  const [retained, setRetained] = useState(0);
  const [recoverable, setRecoverable] = useState(0);
  const [ownsLegacy, setOwnsLegacy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [recoveryOwner] = useState(() => {
    try {
      return accountSubject(api.token);
    } catch {
      return "";
    }
  });
  const [status, setStatus] = useState<string | null>(null);
  const [glossThreshold, setGlossThreshold] = useState(DEFAULT_GLOSS_THRESHOLD);
  const [deliberateApps, setDeliberateApps] = useState("");
  // App-wide language mode — filters words, episodes, everything.
  const lang = useAppLang();
  const condensedPlayback = useCondensedPlayback();
  const wordTools = useWordToolsPreference();
  const transcriptSync = useTranscriptSync();
  // A stored value may predate the fixed list (or be hand-edited) — keep it
  // selectable instead of silently snapping to another language.
  const langOptions = LANGS.includes(lang) ? LANGS : [lang, ...LANGS];

  useEffect(() => {
    void queue.count().then(setQueued);
    void queue.retainedCount().then(setRetained);
    void queue.recoverableCount().then(setRecoverable);
    // Roaming SV-20 gloss threshold (LWW KV) — best-effort read.
    api
      .getSettings()
      .then((res) => {
        const value = res.settings?.["review"]?.value as
          { glossThreshold?: unknown } | undefined;
        const raw = value?.glossThreshold;
        if (typeof raw === "number" && raw > 0 && raw < 1)
          setGlossThreshold(raw);
        const engagement = res.settings?.["engagement"]?.value as
          { deliberateApps?: unknown } | undefined;
        if (typeof engagement?.deliberateApps === "string") {
          setDeliberateApps(engagement.deliberateApps);
        }
      })
      .catch(() => {});
  }, []);

  const saveGlossThreshold = (value: number) => {
    const clamped = Math.min(0.95, Math.max(0.5, value));
    setGlossThreshold(clamped);
    void api
      .putSetting("review.glossThreshold", clamped, Date.now())
      .catch(() => {});
  };

  const syncNow = async () => {
    setStatus("Syncing…");
    try {
      const result = await queue.drain(api, daemonApi);
      setQueued(result.remaining);
      setStatus(
        result.remaining === 0
          ? `Synced ${result.posted} event${result.posted === 1 ? "" : "s"}.`
          : `Sent ${result.posted}, ${result.remaining} still queued ` +
              `(backend unreachable?).`,
      );
    } catch {
      setStatus("Sync failed — a backend is unreachable.");
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Settings" />
      <NetflixImportSection />

      <section className="flex flex-col gap-2">
        <label htmlFor="savi-lang" className="text-sm font-medium text-muted">
          Learning language
        </label>
        <select
          id="savi-lang"
          className={
            "min-h-11 w-full max-w-56 rounded-[10px] border border-border " +
            "bg-surface-2 px-3 text-text"
          }
          value={lang}
          onChange={(e) => setAppLang(e.target.value, api)}
        >
          {langOptions.map((code) => (
            <option key={code} value={code}>
              {langName(code)}
            </option>
          ))}
        </select>
        <p className="text-sm text-muted">
          Spanish, French, German, Japanese and English are analyzed in full —
          words fold onto their dictionary form and the coverage chart works.
          Korean and Chinese record what you meet, but nothing lemmatizes them
          yet.
        </p>
      </section>

      <section
        className={
          "flex flex-col gap-2 rounded-card border border-border bg-surface p-4"
        }
      >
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
          Subtitles show a translation label for words the reviewer estimates
          you'd recall less confidently than this. Lower = fewer labels, more
          retrieval practice.
        </p>
      </section>

      <section
        className={
          "flex flex-col gap-2 rounded-card border border-border bg-surface p-4"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label htmlFor="savi-word-tools" className="text-sm font-medium">
            Word help while listening
          </label>
          <input
            id="savi-word-tools"
            type="checkbox"
            checked={wordTools.enabled}
            onChange={(e) => setWordToolsPreference(api, e.target.checked)}
            className="h-5 w-5 accent-[var(--color-accent)]"
          />
        </div>
        <p className="text-sm text-muted">
          Show furigana, word-status colors, and tap-for-definition help in
          episode transcripts. Turn this off when you want a plain transcript.
        </p>
      </section>

      <section
        className={
          "flex flex-col gap-2 rounded-card border border-border bg-surface " +
          "p-4"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label
            htmlFor="savi-condensed-playback"
            className="text-sm font-medium"
          >
            Default to dialogue only
          </label>
          <input
            id="savi-condensed-playback"
            type="checkbox"
            checked={condensedPlayback.enabled}
            onChange={(e) => setCondensedPlayback(api, e.target.checked)}
            className="h-5 w-5 accent-[var(--color-accent)]"
          />
        </div>
        <p className="text-sm text-muted">
          Skip the long gaps between dialogue lines while re-listening. Leave
          this off to play the full episode, including music, ambience, and
          scene context. You can also change this directly in the player at any
          time.
        </p>
      </section>

      <section
        className={
          "flex flex-col gap-2 rounded-card border border-border bg-surface p-4"
        }
      >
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
              .putSetting(
                "engagement.deliberateApps",
                deliberateApps.trim(),
                Date.now(),
              )
              .catch(() => {})
          }
          className={
            "min-h-11 w-full rounded-[10px] border border-border " +
            "bg-surface-2 px-3 text-text"
          }
        />
        <p className="text-sm text-muted">
          Comma-separated app ids. Audio Savi hears from these counts as focused
          practice rather than background listening — the system tap can't tell
          a drill from a playlist, so you name the difference. Matching is a
          case-insensitive prefix, so{" "}
          <code className="text-text">com.rosettastone</code> covers every app
          they ship. Applies to past sessions too.
        </p>
        {/* Nobody knows their apps' bundle ids, and guessing one silently does
            nothing. The daemon already reports which apps it has heard from —
            offering those as one tap turns a guess into a choice. */}
        <HeardApps
          selected={deliberateApps}
          onAdd={(id) => {
            const next = [
              ...deliberateApps
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              id,
            ].join(", ");
            setDeliberateApps(next);
            void api
              .putSetting("engagement.deliberateApps", next, Date.now())
              .catch(() => {});
          }}
        />
      </section>
      {mobile && (
        <section
          className={
            "rounded-card border border-border bg-surface p-4 " + "space-y-2"
          }
        >
          <h2 className="font-medium">Savi on your phone</h2>
          <p>
            Your account, knowledge, history, and synced recordings are shared
            with desktop Savi.
          </p>
          <p>
            Anki evidence refresh options appear in Watch & Review. Sync
            recordings in desktop settings to listen here. Recording options
            available on this phone appear below.
          </p>
          <p>
            Played recordings are cached on this device. Use Download for
            offline on an episode to keep a copy until you remove it.
          </p>
        </section>
      )}
      {/* Below the card that says "Recording options … appear below". */}
      {mobileCapture}

      <section
        className={
          "rounded-card border border-border bg-surface p-4 " + "space-y-2"
        }
      >
        <h2 className="font-medium">Transcript privacy</h2>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={transcriptSync.enabled}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              setStatus("Saving transcript sync preference…");
              void updateTranscriptSync(api, enabled)
                .then((saved) =>
                  setStatus(
                    saved.enabled
                      ? "Captured transcripts can sync across devices."
                      : "Captured transcripts stay on this device.",
                  ),
                )
                .catch(() =>
                  setStatus(
                    "Transcript sync preference could not be saved. " +
                      "Captured transcripts remain local.",
                  ),
                );
            }}
          />
          <span>
            <span className="block text-text">
              Sync captured transcript text
            </span>
            Off by default. When off—or while Savi is offline—new captured show
            and device-audio readings and their progress are saved locally.
            Turning this off does not delete previously synced copies.
            Translations you enable and explicit study actions may send selected
            passages.
          </span>
        </label>
      </section>

      <section
        className={
          "flex flex-wrap items-center justify-between gap-3 rounded-card " +
          "border border-border bg-surface p-4"
        }
      >
        <span className="text-[15px]">
          {retained > 0 && (
            <span className="block text-sm">
              {retained} older or other-account events remain safely stored on
              this device. Their ownership must be established before syncing.
            </span>
          )}
          {queued} event{queued === 1 ? "" : "s"} queued offline
        </span>
        <button
          className={
            "min-h-11 rounded-[10px] border border-border px-4 text-accent " +
            "hover:bg-surface-2"
          }
          onClick={() => void syncNow()}
        >
          Sync now
        </button>
        {status && <p className="w-full text-sm text-muted">{status}</p>}
      </section>

      {recoverable > 0 && (
        <section
          className={
            "rounded-card border border-border bg-surface p-4 " + "space-y-2"
          }
        >
          <h2 className="font-medium">Recover older offline activity</h2>
          <p>
            {recoverable} older events on this device have no account recorded.
            Recover them only if they belong to you. Recovery adds them to this
            account’s sync queue.
          </p>
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={ownsLegacy}
              onChange={(event) => setOwnsLegacy(event.target.checked)}
            />
            This older activity belongs to me.
          </label>
          <button
            type="button"
            disabled={!ownsLegacy || recovering}
            className={
              "min-h-11 rounded-[10px] border border-border px-4 " +
              "text-accent"
            }
            onClick={() => {
              setRecovering(true);
              void queue
                .recoverLegacy(recoveryOwner)
                .then(async (count) => {
                  setQueued(await queue.count());
                  setRetained(await queue.retainedCount());
                  setRecoverable(await queue.recoverableCount());
                  setStatus(
                    `Recovered ${count} events. Choose Sync now to send them.`,
                  );
                })
                .catch((e) =>
                  setStatus(
                    e instanceof Error
                      ? e.message
                      : "Recovery failed. Your activity is still stored.",
                  ),
                )
                .finally(() => setRecovering(false));
            }}
          >
            Recover my activity
          </button>
        </section>
      )}

      <TargetSettingsSection />
      <ScenePracticeSection />

      <AiProvidersSection />

      <ApiKeysSection />

      <section className="rounded-card border border-border bg-surface p-4">
        <DriveSyncSection openExternal={openExternal ?? defaultOpenExternal} />
      </section>

      {onSignOut && (
        <button
          className={
            "min-h-11 self-start rounded-[10px] border border-border px-4 " +
            "text-danger hover:bg-surface-2"
          }
          onClick={onSignOut}
        >
          Sign out
        </button>
      )}
    </div>
  );
}

/** The `ambient:` bundle ids the tap has actually heard, as one-tap chips.
 *
 *  Exists because the field above is otherwise unusable: a bundle id is not
 *  something anyone knows offhand ("Rosetta Stone" is `com.rosettastone.Learn`,
 *  which you'd have to run `osascript -e 'id of app "Rosetta Stone"'` to
 *  discover), and a wrong guess fails silently — the setting simply matches
 *  nothing. Reading them off real sessions makes the list self-populating. */
function HeardApps({
  selected,
  onAdd,
}: {
  selected: string;
  onAdd(id: string): void;
}) {
  const [apps, setApps] = useState<string[]>([]);

  useEffect(() => {
    // 90 days is generous enough to catch an app used occasionally, and this
    // is the same aggregate the Stats page already loads.
    const toMs = Date.now();
    api
      .engagementStats({ fromMs: toMs - 90 * 86_400_000, toMs })
      .then((r) => {
        const seen = new Set<string>();
        for (const s of r.topSources) {
          const bundle = s.source.startsWith("ambient:")
            ? s.source.slice(8)
            : null;
          if (bundle) seen.add(bundle);
        }
        setApps([...seen].sort());
      })
      .catch(() => {});
  }, []);

  // Already-listed apps drop out of the suggestions — the prefix rule means
  // `com.rosettastone` already covers `com.rosettastone.Learn`.
  const chosen = selected
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const suggestions = apps.filter(
    (a) => !chosen.some((c) => a.toLowerCase().startsWith(c)),
  );
  if (suggestions.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted">
        Apps Savi has heard, tap to add:
      </span>
      <div className="flex flex-wrap gap-2">
        {suggestions.map((app) => (
          <button
            key={app}
            type="button"
            onClick={() => onAdd(app)}
            className={
              "min-h-9 rounded-full border border-border px-3 text-sm " +
              "text-muted hover:border-accent hover:text-text"
            }
          >
            + {app}
          </button>
        ))}
      </div>
    </div>
  );
}
