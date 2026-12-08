import LoadingLabel from "./LoadingLabel";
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
import SettingsGroup from "./SettingsGroup";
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
  const [syncing, setSyncing] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  const [privacyStatus, setPrivacyStatus] = useState("");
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
    if (syncing) return;
    setSyncing(true);
    setStatus(null);
    try {
      const result = await queue.drain(api, daemonApi);
      setQueued(result.remaining);
      setStatus(
        result.remaining === 0
          ? "Activity synced."
          : "Some activity is still on this device. Try syncing again.",
      );
    } catch {
      setStatus("Sync failed. Your activity is still on this device.");
    } finally {
      setSyncing(false);
    }
  };

  async function savePrivacy(enabled: boolean) {
    setSavingPrivacy(true);
    setPrivacyStatus("");
    try {
      const saved = await updateTranscriptSync(api, enabled);
      setPrivacyStatus(
        saved.enabled
          ? "Captured transcripts can sync across devices."
          : "Captured transcripts stay on this device.",
      );
    } catch {
      setPrivacyStatus(
        enabled
          ? "Sync could not be enabled. Try again when connected."
          : "Sync is off here. Your account still needs updating.",
      );
    } finally {
      setSavingPrivacy(false);
    }
  }

  return (
    <div className="settings-page mx-auto flex max-w-2xl flex-col p-4 md:p-6">
      <PageHeader title="Settings" />
      <section className="settings-language">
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
        {(lang === "ko" || lang === "zh") && (
          <p className="text-sm text-muted">
            Encounters are recorded. Word coverage is unavailable in this
            language.
          </p>
        )}
      </section>
      <SettingsGroup title="Playback and subtitles" icon="headphones">
        <section className="settings-item">
          <label className="settings-toggle">
            <span>Word help while listening</span>
            <input
              id="savi-word-tools"
              type="checkbox"
              checked={wordTools.enabled}
              onChange={(e) => setWordToolsPreference(api, e.target.checked)}
              className="h-5 w-5 accent-[var(--color-accent)]"
            />
          </label>
          <p className="text-sm text-muted">
            Show furigana, vocabulary colors, and word lookups in episode
            transcripts.
          </p>
        </section>
        <section className="settings-item">
          <label className="settings-toggle">
            <span>Default to dialogue only</span>
            <input
              id="savi-condensed-playback"
              type="checkbox"
              checked={condensedPlayback.enabled}
              onChange={(e) => setCondensedPlayback(api, e.target.checked)}
              className="h-5 w-5 accent-[var(--color-accent)]"
            />
          </label>
          <p className="text-sm text-muted">
            Skip gaps between lines. You can change this in the player.
          </p>
        </section>
        <section className="settings-item">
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
            Lower the threshold to see fewer subtitle hints.
          </p>
        </section>
      </SettingsGroup>
      <SettingsGroup title="Study and practice" icon="review">
        <TargetSettingsSection />
        <ScenePracticeSection />
      </SettingsGroup>
      <SettingsGroup title="Privacy and sync" icon="cloud">
        <section className="settings-item">
          <label className="settings-toggle">
            <span>Sync captured transcripts</span>
            <input
              type="checkbox"
              className="h-5 w-5 accent-[var(--color-accent)]"
              aria-describedby="savi-transcript-privacy"
              checked={transcriptSync.enabled}
              disabled={savingPrivacy}
              onChange={(event) => void savePrivacy(event.target.checked)}
            />
          </label>
          <p id="savi-transcript-privacy" className="text-sm text-muted">
            When off, new captures and their reading progress stay here.
            Existing cloud copies remain. Translation and study can send
            selected passages.
          </p>
          <p role="status" className="empty:hidden text-sm text-muted">
            {savingPrivacy ? (
              <LoadingLabel>Saving…</LoadingLabel>
            ) : (
              privacyStatus ||
              (transcriptSync.pendingOptOut &&
                "Sync is off here. Your account still needs updating.")
            )}
          </p>
          {transcriptSync.pendingOptOut && !savingPrivacy && (
            <button
              type="button"
              className="settings-key-trigger justify-self-start"
              onClick={() => void savePrivacy(false)}
            >
              Retry account update
            </button>
          )}
        </section>
        {(queued > 0 || retained > 0 || status) && (
          <section
            className={
              "flex flex-wrap items-center justify-between gap-3 " +
              "rounded-card border border-border bg-surface p-4"
            }
          >
            <span className="text-[15px]">
              {retained > 0 && (
                <span className="block text-sm">
                  {retained} older or other-account events remain safely stored
                  on this device. Their ownership must be established before
                  syncing.
                </span>
              )}
              {queued > 0 &&
                `${queued} event${queued === 1 ? "" : "s"} waiting to sync`}
            </span>
            {queued > 0 && (
              <button
                className={
                  "min-h-11 rounded-[10px] border border-border px-4 " +
                  "text-accent hover:bg-surface-2"
                }
                disabled={syncing}
                onClick={() => void syncNow()}
              >
                {syncing ? <LoadingLabel>Syncing…</LoadingLabel> : "Sync now"}
              </button>
            )}
            {status && (
              <p role="status" className="w-full text-sm text-muted">
                {status}
              </p>
            )}
          </section>
        )}
        {recoverable > 0 && (
          <section
            className={
              "rounded-card border border-border bg-surface p-4 " + "space-y-2"
            }
          >
            <h2 className="font-medium">Recover older offline activity</h2>
            <p>
              {recoverable} older events on this device have no account
              recorded. Recover them only if they belong to you. Recovery adds
              them to this account’s sync queue.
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
                      `Recovered ${count} events. Choose Sync now to send.`,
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

        <section className="rounded-card border border-border bg-surface p-4">
          <DriveSyncSection
            openExternal={openExternal ?? defaultOpenExternal}
          />
        </section>
      </SettingsGroup>
      <SettingsGroup title="Viewing history and activity" icon="stats">
        <NetflixImportSection />
        <section className="settings-item">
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
            Enter app IDs separated by commas. Matching prefixes count toward
            focused practice, including past sessions.
          </p>
          {/* Suggest the app IDs already present in listening history. */}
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
      </SettingsGroup>
      <SettingsGroup title="AI and subtitle keys" icon="sparkles">
        <AiProvidersSection />
        <ApiKeysSection />
      </SettingsGroup>
      {mobile && mobileCapture}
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
