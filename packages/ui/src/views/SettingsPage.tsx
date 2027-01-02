import SettingsToggle from "./settings/SettingsToggle";
import SearchField from "./SearchField";
import PreferenceSwitch from "./PreferenceSwitch";
import ConnectionHelp from "./ConnectionHelp";
import AccountSettings from "./AccountSettings";
import ReaderAppearance from "./ReaderAppearance";
import LearningLanguage from "./LearningLanguage";
import Icon from "./Icon";
import { changeAppearance, changeMotion } from "../lib/appearance";
import "../coast/preferences.css";
import {
  goBack,
  navigate,
  openedFromMore,
  sharedPageOrigin,
} from "../lib/navigation";
import Appearance from "./Appearance";
import VocabularySetup from "./VocabularySetup";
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
import { api } from "../lib/instances";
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
  TranscriptSyncControl,
  useTranscriptPrivacy,
} from "./settings/TranscriptSyncControl";
import * as legacyActivity from "./settings/useLegacyActivityRecovery";
import { RecoveryConfirmation } from "./settings/RecoveryConfirmation";
import { DeliberatePractice } from "./settings/DeliberatePractice";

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
  const { retained, recoverable, recovering, status, confirmRecovery } =
    legacyActivity.useLegacyActivityRecovery();
  const transcriptPrivacy = useTranscriptPrivacy();
  const { transcriptSync } = transcriptPrivacy;
  const [glossThreshold, setGlossThreshold] = useState(DEFAULT_GLOSS_THRESHOLD);
  const [deliberateApps, setDeliberateApps] = useState("");
  // App-wide language mode — filters words, episodes, everything.
  const lang = useAppLang();
  const condensedPlayback = useCondensedPlayback();
  const wordTools = useWordToolsPreference();
  // A stored value may predate the fixed list (or be hand-edited) — keep it
  // selectable instead of silently snapping to another language.
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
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
  const privacy = (
    <TranscriptSyncControl
      descriptionId="savi-transcript-privacy"
      privacy={transcriptPrivacy}
    />
  );
  const recovery = (
    <>
      {recoverable > 0 && (
        <RecoveryConfirmation
          key={recoverable}
          recoverable={recoverable}
          recovering={recovering}
          confirm={confirmRecovery}
        />
      )}
    </>
  );
  const practice = (
    <DeliberatePractice
      control={listening}
      deliberateApps={deliberateApps}
      setDeliberateApps={setDeliberateApps}
    />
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
      privacy={
        <TranscriptSyncControl
          descriptionId="drive-transcript-privacy"
          privacy={transcriptPrivacy}
        />
      }
    />
  );
  const back = drive
    ? sharedPageOrigin()?.label
    : openedFromMore()
      ? "More"
      : undefined;
  if (drive)
    return (
      <div
        className={
          "settings-page coast-drive " + "mx-auto flex max-w-2xl flex-col p-6"
        }
      >
        <button
          className="preferences-back"
          aria-label={back ? "Back to " + back : "Back"}
          onClick={goBack}
        >
          <Icon name="back" size={18} />
          {back ?? "Back"}
        </button>
        <PageHeader title="Google Drive audio" />
        {audioSettings}
      </div>
    );
  return (
    <div className="settings-page more-preferences">
      <button
        className="preferences-back"
        aria-label={back ? "Back to " + back : "Back"}
        onClick={goBack}
      >
        <Icon name="back" size={18} />
        {back ?? "Back"}
      </button>
      <PageHeader title="Settings" />
      {choosing && <LearningLanguage close={() => setChoosing(false)} />}
      <SearchField
        input={{
          className: "settings-search",
          id: "preference-search",
          placeholder: "Find a preference",
          "aria-label": "Find a preference",
          value: query,
          onChange: (event) => setQuery(event.target.value),
        }}
      />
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
        <div className="quick-preferences">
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
          <PreferenceSwitch
            className="pref-toggle"
            hidden={!"night mode".includes(filter)}
            checked={night}
            onChange={(checked) => changeAppearance(checked ? "dark" : "light")}
          >
            <Icon name="moon" size={20} />
            Night mode
          </PreferenceSwitch>
          <PreferenceSwitch
            className="pref-toggle"
            hidden={!"reduce motion".includes(filter)}
            checked={motion}
            onChange={(checked) => {
              setMotion(checked);
              changeMotion(checked);
            }}
          >
            <Icon name="sliders" size={20} />
            Reduce motion
          </PreferenceSwitch>
        </div>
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
          <SettingsToggle
            inputId="savi-word-tools"
            title="Word help while listening"
            checked={wordTools.enabled}
            onChange={(checked) => setWordToolsPreference(api, checked)}
            description={
              <>
                Show furigana, vocabulary colors, and word lookups in episode
                transcripts.
              </>
            }
          />
          <SettingsToggle
            inputId="savi-condensed-playback"
            title="Default to dialogue only"
            checked={condensedPlayback.enabled}
            onChange={(checked) => setCondensedPlayback(api, checked)}
            description={
              <>Skip gaps between lines. You can change this in the player.</>
            }
          />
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
        {mobile && mobileCapture && (
          <div
            className="settings-group capture-preference"
            hidden={!"record device audio capture".includes(filter)}
          >
            {mobileCapture}
          </div>
        )}
        {!filter && <h2 className="pref-subtitle">Services</h2>}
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
      {filter && (
        <div className="pref-empty" role="status">
          No matching preferences
          <button
            onClick={() => {
              setQuery("");
              document.getElementById("preference-search")?.focus();
            }}
          >
            Clear search
          </button>
        </div>
      )}
    </div>
  );
}
