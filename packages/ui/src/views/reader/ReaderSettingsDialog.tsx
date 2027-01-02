import { ReaderToggle } from "../ReaderControls";
import { matchesLanguage } from "../../lib/languageTag";
import type { ReadingDocument, ReadingRecord } from "../../lib/reading";
import type { ReadingRepository } from "../../lib/readingRepository";
import type { ReadingPreferences } from "../../lib/readingPreferences";
import PreferenceSwitch from "../PreferenceSwitch";
import { TextAppearance } from "../ReaderAppearance";
import LoadingLabel from "../LoadingLabel";
import ReadingCredits from "../ReadingCredits";
import ReadingDialog from "../ReadingDialog";
import ReadingExportQueue from "../ReadingExportQueue";
import ReadingOfflineDictionary from "../ReadingOfflineDictionary";
import ReaderStudySettings from "../ReaderStudySettings";
import SettingsGroup from "../SettingsGroup";
import { ReaderBookAudioSettings } from "./ReaderBookAudioSettings";
import { RetryWordDetails } from "./RetryWordDetails";
import type { ReaderAudio } from "./useReaderAudio";
import type { ReaderExports } from "./useReaderExports";

export function ReaderSettingsDialog({
  doc,
  record,
  repository,
  audioSource,
  exportControls: { exporting, exportText },
  close,
  prefs,
  preferences,
  isJapanese,
  hasReadings,
  currentPassage,
  showEnglish,
  setShowEnglish,
  error,
  notice,
  evidenceError,
  retryEvidence,
  sleepUntil,
  setSleep,
  archiveBook,
}: {
  doc: ReadingDocument;
  record: ReadingRecord;
  repository: ReadingRepository;
  audioSource: ReaderAudio;
  exportControls: ReaderExports;
  close: () => void;
  prefs: ReadingPreferences;
  preferences: (patch: Partial<ReadingPreferences>) => void;
  isJapanese: boolean;
  hasReadings: boolean;
  currentPassage: number;
  showEnglish: boolean;
  setShowEnglish: (checked: boolean) => void;
  error: string;
  notice: string;
  evidenceError: string;
  retryEvidence: () => void;
  sleepUntil: number | null;
  setSleep: (minutes: number | null) => void;
  archiveBook: () => void;
}) {
  const manageBookBody = (
    <>
      <button disabled={exporting} onClick={() => void exportText()}>
        {exporting ? (
          <LoadingLabel>Preparing export…</LoadingLabel>
        ) : (
          "Export text and alignment"
        )}
      </button>
      <button onClick={archiveBook}>Archive book</button>
      <small>Archived books can be restored from the library.</small>
    </>
  );
  const wordStudyBody = (
    <div className="reading-settings">
      <ReaderStudySettings prefs={prefs} update={preferences} />
      <PreferenceSwitch
        className="coast-after"
        checked={prefs.sentenceTranslation}
        onChange={(checked) => preferences({ sentenceTranslation: checked })}
        role="checkbox"
      >
        Sentence translation in word dialogs
      </PreferenceSwitch>
      {doc.origin === "device-capture" && (
        <p className="reading-small">
          Translation sends the selected passage even when transcript sync is
          off.
        </p>
      )}
      {evidenceError && <RetryWordDetails retry={retryEvidence} />}
    </div>
  );
  return (
    <ReadingDialog
      surface="preferences"
      title="Reader settings"
      heading="Text and reading aids"
      onClose={close}
    >
      <div className="reading-settings">
        {error && (
          <p role="alert" className="reading-study-success reading-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="reading-study-success">
            {notice}
          </p>
        )}
        <TextAppearance
          prefs={prefs}
          update={preferences}
          lang={isJapanese ? "ja" : doc.lang}
          hasReadings={!!hasReadings}
          sample={
            isJapanese
              ? undefined
              : doc.sentences[currentPassage]?.text.slice(0, 100)
          }
        />
        <PreferenceSwitch
          className="coast-after"
          checked={prefs.wordColor}
          onChange={(checked) => preferences({ wordColor: checked })}
          role="checkbox"
        >
          Color words by learning status
        </PreferenceSwitch>
        <ul className="reading-color-key" aria-label="Word color key">
          <li>
            <span className="reading-color-swatch is-learning" />
            Blue · Learning
          </li>
          <li>
            <span className="reading-color-swatch is-seen" />
            Dark blue · Seen before
          </li>
          <li>
            <span className="reading-color-swatch is-new" />
            Orange · New to your recorded history
          </li>
          <li>
            <span className="reading-color-swatch is-known" />
            White · Known, grammar, or unassessed
          </li>
        </ul>
        {!matchesLanguage(doc.lang, "en") && (
          <ReaderToggle
            label="Show English translations"
            description="Sends visible passages to the translation provider."
            checked={showEnglish}
            onChange={setShowEnglish}
          />
        )}
        <SettingsGroup title="Word study" icon="book">
          {wordStudyBody}
        </SettingsGroup>
        {prefs.showAnkiExport && (
          <SettingsGroup title="Anki exports" icon="cards">
            <ReadingExportQueue repository={repository} />
          </SettingsGroup>
        )}
        <SettingsGroup title="Listening" icon="headphones">
          <div className="reading-settings">
            <PreferenceSwitch
              role="checkbox"
              inputFirst
              checked={prefs.intensive}
              onChange={(intensive) => preferences({ intensive })}
            >
              Pause after each sentence
            </PreferenceSwitch>
            <label>
              Sleep timer
              <select
                aria-label="Sleep timer"
                value={sleepUntil ? "active" : ""}
                onChange={(e) => {
                  if (e.target.value !== "active")
                    setSleep(e.target.value ? Number(e.target.value) : null);
                }}
                disabled={!audioSource.url}
              >
                <option value="">Off</option>
                {sleepUntil && <option value="active">Timer active</option>}
                {[5, 10, 15, 30, 45, 60].map((n) => (
                  <option key={n} value={n}>
                    {n} minutes
                  </option>
                ))}
              </select>
            </label>
          </div>
        </SettingsGroup>
        {isJapanese && (
          <SettingsGroup title="Offline Japanese dictionary" icon="download">
            <ReadingOfflineDictionary />
          </SettingsGroup>
        )}

        <SettingsGroup title="Audiobook" icon="waveform">
          <ReaderBookAudioSettings
            source={doc.source}
            progress={record.progress}
            audioSource={audioSource}
          />
        </SettingsGroup>
        <SettingsGroup title="Manage book" icon="settings">
          {manageBookBody}
        </SettingsGroup>
        <SettingsGroup title="Reading data sources" icon="copies">
          <ReadingCredits />
        </SettingsGroup>
      </div>
    </ReadingDialog>
  );
}
