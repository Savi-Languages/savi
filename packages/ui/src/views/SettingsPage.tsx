import AssistantAccess from "./AssistantAccess";
import BackgroundListening from "./BackgroundListening";
import ConnectionHelp from "./ConnectionHelp";
import AccountSettings from "./AccountSettings";
import ReaderAppearance from "./ReaderAppearance";
import LearningLanguage from "./LearningLanguage";
import Icon from "./Icon";
import { changeAppearance, changeMotion } from "../lib/appearance";
import { goBack, navigate } from "../lib/navigation";
import Appearance from "./Appearance";
import VocabularySetup from "./VocabularySetup";
import LoadingLabel from "./LoadingLabel";
import { accountSubject } from "../lib/accountSubject";
import TargetSettingsSection from "./TargetSettingsSection";
import { useEffect, useState } from "react";
import { langName, useAppLang } from "../lib/appLang";
import {
  setCondensedPlayback,
  useCondensedPlayback,
} from "../lib/condensedPlayback";
import {
  setWordToolsPreference,
  useWordToolsPreference,
} from "../lib/wordToolsPreference";
import { api, queue } from "../lib/instances";
import { syncAccountProgress } from "../lib/accountProgress";
import ProgressSyncPanel from "./ProgressSyncPanel";
import Recommendations from "./Recommendations";
import NetflixImportSection from "./NetflixImportSection";
import AiProvidersSection from "./AiProvidersSection";
import ScenePracticeSection from "./ScenePracticeSection";
import ApiKeysSection from "./ApiKeysSection";
import DriveSyncSection from "./DriveSyncSection";
import PageHeader from "./PageHeader";
import {
  PreferencePage as SettingsGroup,
  PreferenceFilter,
} from "./SettingsGroup";
import {
  updateTranscriptSync,
  useTranscriptSync,
} from "../lib/transcriptSyncSettings";

interface Props {
  background?: boolean;
  privacyOnly?: boolean;
  drive?: boolean;
  languagePack?: import("react").ReactNode;
  listening?: import("./BackgroundListening").ListeningControl;
  mobileCapture?: import("react").ReactNode;
  mobile?: boolean;
  /**
   * When provided (the web/desktop hosts pass it), render a sign-out action.
   */
  email?: string;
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
  background,
  privacyOnly,
  drive,
  email,
  onSignOut,
  openExternal,
  mobile,
  listening,
  mobileCapture,
  languagePack,
}: Props) {
  const [sceneRevision, updateScenes] = useState(0);
  const [retained, setRetained] = useState(0);
  const [recoverable, setRecoverable] = useState(0);
  const [recovering, setRecovering] = useState(false);
  const [recoveryOwner] = useState(() => {
    try {
      return accountSubject(api.token);
    } catch {
      return "";
    }
  });
  const [status, setStatus] = useState<string | null>(null);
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
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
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

  async function savePrivacy(enabled: boolean) {
    setSavingPrivacy(true);
    setPrivacyStatus("");
    try {
      const saved = await updateTranscriptSync(api, enabled);
      if (saved.enabled) void syncAccountProgress().catch(() => {});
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

  const [query, setQuery] = useState("");
  const [night, setNight] = useState(
    () => document.documentElement.dataset.coast === "dark",
  );
  const [motion, setMotion] = useState(() =>
    document.documentElement.hasAttribute("data-reduce-motion"),
  );
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setNight(document.documentElement.dataset.coast === "dark"),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-coast"],
    });
    return () => observer.disconnect();
  }, []);
  const filter = query.trim().toLowerCase();
  const transcriptControl = (descriptionId: string) => (
    <section className="settings-item">
      <label className="settings-toggle">
        <span>Sync captured transcripts</span>
        <input
          type="checkbox"
          className="h-5 w-5 accent-[var(--color-accent)]"
          aria-describedby={descriptionId}
          checked={transcriptSync.enabled}
          disabled={savingPrivacy}
          onChange={(event) => void savePrivacy(event.target.checked)}
        />
      </label>
      <p id={descriptionId} className="text-sm text-muted">
        Bookmarks and positions sync automatically when signed in. Turn this on
        to also upload transcript text. Turning it off leaves existing cloud
        copies in place. Translation and study can send selected passages.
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
  );
  const privacy = (
    <>
      {transcriptControl("savi-transcript-privacy")}
      {typeof location !== "undefined" &&
        (location.hostname === "tauri.localhost" ||
          location.protocol === "tauri:") && (
          <AssistantAccess key={lang} lang={lang} />
        )}
    </>
  );
  const recovery = (
    <>
      {recoverable > 0 && (
        <RecoveryConfirmation
          key={recoverable}
          recoverable={recoverable}
          recovering={recovering}
          confirm={() => {
            setRecovering(true);

            void queue
              .recoverLegacy(recoveryOwner)
              .then(async (count) => {
                setRetained(await queue.retainedCount());
                setRecoverable(await queue.recoverableCount());
                setStatus(`Recovered ${count} events for this account.`);
                void syncAccountProgress().catch(() => {});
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
        />
      )}
    </>
  );
  const practice = (
    <BackgroundListening
      control={listening}
      count={deliberateApps.split(",").filter((v) => v.trim()).length}
    >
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
    </BackgroundListening>
  );
  if (background && listening)
    return (
      <div className="settings-page background-page">
        <button className="back-settings" onClick={goBack}>
          <Icon name="back" size={16} />
          Settings
        </button>
        <h1>Background listening</h1>
        {practice}
      </div>
    );
  const audioSettings = (
    <DriveSyncSection
      openExternal={openExternal ?? defaultOpenExternal}
      transcriptState={
        transcriptSync.pendingOptOut
          ? "Opt-out pending"
          : transcriptSync.enabled
            ? "Account"
            : "Local"
      }
      privacy={transcriptControl("drive-transcript-privacy")}
    />
  );
  if (drive)
    return (
      <div
        className={
          "settings-page coast-drive " + "mx-auto flex max-w-2xl flex-col p-6"
        }
      >
        <button className="preferences-back" aria-label="Back" onClick={goBack}>
          <Icon name="back" size={20} />
        </button>
        <PageHeader title="Google Drive audio" />
        {audioSettings}
      </div>
    );
  return (
    <div className="settings-page mx-auto flex max-w-2xl flex-col p-4 md:p-6">
      <button className="preferences-back" aria-label="Back" onClick={goBack}>
        <Icon name="back" size={20} />
      </button>
      <PageHeader title="Settings" />
      {choosing && <LearningLanguage close={() => setChoosing(false)} />}
      <div className="pref-find">
        <Icon name="search" size={18} />
        <input
          type="search"
          className="settings-search"
          placeholder="Find a preference"
          aria-label="Find a preference"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <PreferenceFilter.Provider value={filter}>
        <AccountSettings
          privacyOnly={privacyOnly}
          email={email}
          filter={filter}
          privacy={privacy}
          practice={practice}
          audio={audioSettings}
          providers={
            <AiProvidersSection
              onSceneChange={() => updateScenes((v) => v + 1)}
            />
          }
          recovery={recovery}
          earlier={recoverable}
          status={status}
          signOut={onSignOut}
        />
        <div hidden={!"learning language".includes(filter)}>
          <section className="settings-group">
            <button className="pref-row" onClick={() => setChoosing(true)}>
              <Icon name="globe" size={20} />
              <span>
                Learning language
                <small className="block text-muted">{langName(lang)}</small>
              </span>
            </button>

            {(lang === "ko" || lang === "zh") && (
              <p className="text-sm text-muted">
                Encounters are recorded. Word coverage is unavailable in this
                language.
              </p>
            )}
          </section>
          {languagePack}
        </div>
        <label className="pref-toggle" hidden={!"night mode".includes(filter)}>
          <Icon name="moon" size={20} />
          Night mode
          <input
            type="checkbox"
            role="switch"
            checked={night}
            onChange={(e) =>
              changeAppearance(e.target.checked ? "dark" : "light")
            }
          />
        </label>
        <label
          className="pref-toggle"
          hidden={!"reduce motion".includes(filter)}
        >
          <Icon name="sliders" size={20} />
          Reduce motion
          <input
            type="checkbox"
            role="switch"
            checked={motion}
            onChange={(e) => {
              setMotion(e.target.checked);
              changeMotion(e.target.checked);
            }}
          />
        </label>
        {!filter && <h2 className="pref-subtitle">Study</h2>}

        <SettingsGroup
          title="Playback and subtitles"
          keywords="dialogue gloss furigana threshold"
          icon="captions"
        >
          <div className="settings-group">
            <button className="pref-row" onClick={() => setChoosing(true)}>
              <Icon name="globe" />
              <span>
                Learning language
                <small className="block text-muted">{langName(lang)}</small>
              </span>
            </button>
          </div>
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
            <label
              htmlFor="savi-gloss-threshold"
              className="text-sm font-medium"
            >
              Gloss words below{" "}
              <output>{Math.round(glossThreshold * 100)}% recall</output>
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
        <SettingsGroup
          title="Reader appearance"
          icon="book"
          keywords="furigana size night font text spacing"
        >
          <ReaderAppearance />
        </SettingsGroup>
        <SettingsGroup
          title="Study and vocabulary"
          keywords="targets words anki import"
          icon="globe"
        >
          {lang === "ja" && <VocabularySetup />}
          <TargetSettingsSection />
        </SettingsGroup>
        <SettingsGroup title="Situation practice" icon="speech">
          <ScenePracticeSection key={sceneRevision} />
        </SettingsGroup>
        <SettingsGroup
          title="Recommendations"
          keywords="difficulty format forecasts speed"
          icon="book"
        >
          <Recommendations />
        </SettingsGroup>
        <SettingsGroup
          title="Review settings"
          keywords="appearance flashcard ratings"
          icon="review"
        >
          <Appearance key={String(night)} />
        </SettingsGroup>
        {!filter && <h2 className="pref-subtitle">Your data</h2>}
        <SettingsGroup title="Progress sync" icon="cloud">
          <ProgressSyncPanel key={String(transcriptSync.enabled)} />
        </SettingsGroup>
        <SettingsGroup
          title="Privacy and sync"
          keywords="transcript recover offline activity"
          icon="settings"
        >
          {privacy}
          {(retained > 0 || status) && (
            <section
              className={
                "flex flex-wrap items-center justify-between gap-3 " +
                "rounded-card border border-border bg-surface p-4"
              }
            >
              <span className="text-[15px]">
                {retained > 0 && (
                  <span className="block text-sm">
                    {retained} older or other-account events remain safely
                    stored on this device. Their ownership must be established
                    before syncing.
                  </span>
                )}
              </span>
              {status && (
                <p role="status" className="w-full text-sm text-muted">
                  {status}
                </p>
              )}
            </section>
          )}
          {recovery}
        </SettingsGroup>
        <SettingsGroup
          title="Google Drive audio"
          keywords="audio sync google drive"
          icon="cloud"
        >
          {audioSettings}
        </SettingsGroup>
        <SettingsGroup
          title="Import viewing history"
          keywords="netflix"
          icon="stats"
        >
          <NetflixImportSection />
        </SettingsGroup>
        {listening ? (
          <div
            className="settings-group"
            hidden={
              !(
                "background listening practice apps deliberate " +
                "activity recording tray consent"
              ).includes(filter)
            }
          >
            <button
              className="pref-row"
              onClick={() => navigate({ page: "settings", background: true })}
            >
              <Icon name="headphones" />
              <span>Background listening</span>
            </button>
          </div>
        ) : (
          practice
        )}
        <SettingsGroup
          title="AI providers"
          keywords="models keys"
          icon="sparkles"
        >
          <AiProvidersSection
            onSceneChange={() => updateScenes((v) => v + 1)}
          />
        </SettingsGroup>
        <SettingsGroup
          title="Subtitle keys"
          keywords="opensubtitles"
          icon="captions"
        >
          <ApiKeysSection />
        </SettingsGroup>
        <SettingsGroup
          title="Connection help"
          keywords="diagnostics troubleshooting network"
          icon="cloud"
        >
          <ConnectionHelp drive />
        </SettingsGroup>
      </PreferenceFilter.Provider>
      {mobile && mobileCapture}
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
        Apps Soak has heard, tap to add:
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

function RecoveryConfirmation({
  recoverable,
  recovering,
  confirm,
}: {
  recoverable: number;
  recovering: boolean;
  confirm: () => void;
}) {
  const [ownsLegacy, setOwnsLegacy] = useState(false);
  return (
    <section className="account-recovery">
      <p>
        You have {recoverable} {recoverable === 1 ? "event" : "events"} without
        an account. Recover only the activity that belongs to you.
      </p>
      <p className="coast-recovery-help">
        Recovered events will join the queue for this account. Other accounts’
        records stay separate.
      </p>
      <label className="account-owner">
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
        className="coast-sheet-done"
        onClick={() => {
          setOwnsLegacy(false);
          confirm();
        }}
      >
        <Icon name="refresh" size={17} /> Recover my activity
      </button>
    </section>
  );
}
