import { CaptionOptions, type useCaptionMode } from "../ListeningCaptions";
import type { CaptionTrust } from "../../lib/types";
import type { useDisplayPreferences } from "./useDisplayPreferences";
import type { useTranscriptStudy } from "./useTranscriptStudy";
import { TitleAndDescription } from "../TitleAndDescription";
import PreferenceSwitch from "../PreferenceSwitch";
import { matchesLanguage } from "../../lib/languageTag";
import SettingsGroup from "../SettingsGroup";
import { AnkiExportPreference } from "../ReaderStudySettings";
import { api } from "../../lib/instances";
import { useReadingPreferences } from "../../lib/readingPreferences";
import { setWordToolsPreference } from "../../lib/wordToolsPreference";
import ReadingOfflineDictionary from "../ReadingOfflineDictionary";
function DisplayChoice({
  label,
  checked,
  onChange,
  children,
}: {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
  children: string;
}) {
  return (
    <PreferenceSwitch
      className="player-setting-toggle"
      label={label}
      checked={checked}
      onChange={onChange}
    >
      <TitleAndDescription title={label} description={children} />
    </PreferenceSwitch>
  );
}
export function TranscriptOptions({
  captionControl,
  captionTrust,
  display,
  study,
  studyPreferences,
  episodeLang,
  translationTarget,
}: {
  captionControl: ReturnType<typeof useCaptionMode>;
  captionTrust?: CaptionTrust;
  display: ReturnType<typeof useDisplayPreferences>;
  study: ReturnType<typeof useTranscriptStudy>;
  studyPreferences: ReturnType<typeof useReadingPreferences>;
  episodeLang?: string | null;
  translationTarget: string | null;
}) {
  const {
    highlightTargets,
    setHighlight,
    furigana,
    setFurigana,
    wordColor,
    setWordColor,
    showTranslations,
    setShowTranslations,
  } = display;
  const { wordTools, hasReadings, studyError, retryStudy } = study;
  return (
    <>
      <section
        className="player-settings-section"
        aria-label="Transcript display"
      >
        <SettingsGroup title="Transcript display" icon="captions">
          <CaptionOptions control={captionControl} />
          <AnkiExportPreference
            prefs={studyPreferences.preferences}
            update={studyPreferences.update}
          />
          <PreferenceSwitch
            className="player-setting-toggle"
            checked={wordTools.enabled}
            onChange={(checked) => setWordToolsPreference(api, checked)}
            label="Word tools"
          >
            <span>Word tools</span>
          </PreferenceSwitch>
          <PreferenceSwitch
            className="player-setting-toggle"
            checked={highlightTargets}
            onChange={setHighlight}
            role="checkbox"
          >
            <span>Highlight listening targets</span>
          </PreferenceSwitch>
          {captionTrust && (
            <p className="text-sm text-muted">
              {
                {
                  human: "Creator-provided captions",
                  auto: "Auto-generated captions",
                  autoTranslated: "Auto-translated captions",
                }[captionTrust]
              }
            </p>
          )}
          {translationTarget ? (
            <DisplayChoice
              label="Show translations"
              checked={showTranslations}
              onChange={setShowTranslations}
            >
              Show an English machine translation of this transcript.
            </DisplayChoice>
          ) : (
            <p className="player-settings-note">
              Translations are hidden for English audio.
            </p>
          )}
          {study.annotated.size > 0 && (
            <div className="transcript-tools">
              {hasReadings && (
                <button
                  type="button"
                  className={["chip", furigana ? "on" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  aria-pressed={furigana}
                  onClick={() => setFurigana((v) => !v)}
                >
                  Furigana
                </button>
              )}
              <button
                type="button"
                className={["chip", wordColor ? "on" : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-pressed={wordColor}
                onClick={() => setWordColor((v) => !v)}
              >
                Colors
              </button>
            </div>
          )}
          <DisplayChoice
            label="Sentence translation in word dialogs"
            checked={studyPreferences.preferences.sentenceTranslation}
            onChange={(checked) =>
              studyPreferences.update({ sentenceTranslation: checked })
            }
          >
            Show the full sentence in English in Reading and Re-listen.
          </DisplayChoice>
          {studyError && (
            <p className="player-settings-note" role="status">
              {studyError}{" "}
              <button className="linklike" onClick={retryStudy}>
                Retry word tools
              </button>
            </p>
          )}
        </SettingsGroup>
      </section>

      {matchesLanguage(episodeLang, "ja") && wordTools.enabled && (
        <SettingsGroup title="Offline Japanese dictionary" icon="download">
          <ReadingOfflineDictionary />
        </SettingsGroup>
      )}
    </>
  );
}
