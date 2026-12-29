import PreferenceSwitch from "./PreferenceSwitch";
import type { ReadingPreferences } from "../lib/readingPreferences";

export default function ReaderStudySettings({
  prefs,
  update,
  sheet,
}: {
  prefs: ReadingPreferences;
  sheet?: boolean;
  update: (patch: Partial<ReadingPreferences>) => void;
}) {
  return (
    <>
      <PreferenceSwitch
        role="checkbox"
        inputFirst
        checked={!!prefs.automaticExamples}
        onChange={(automaticExamples) => update({ automaticExamples })}
      >
        {sheet ? (
          <span>
            Examples and explanations
            <small>
              Show examples and an AI explanation when a word opens.
            </small>
          </span>
        ) : (
          "Automatically show examples and AI explanations"
        )}
      </PreferenceSwitch>
      <PreferenceSwitch
        role="checkbox"
        inputFirst
        checked={!!prefs.fullStudyContext}
        onChange={(fullStudyContext) => update({ fullStudyContext })}
      >
        {sheet ? (
          <span>
            Use the episode for context
            <small>
              Include the transcript with AI requests for this episode.
            </small>
          </span>
        ) : (
          "Use the episode transcript for AI context"
        )}
      </PreferenceSwitch>
      <AnkiExportPreference prefs={prefs} update={update} />
    </>
  );
}

export function AnkiExportPreference({
  prefs,
  update,
}: {
  prefs: ReadingPreferences;
  update: (patch: Partial<ReadingPreferences>) => void;
}) {
  return (
    <PreferenceSwitch
      role="checkbox"
      inputFirst
      checked={prefs.showAnkiExport === true}
      onChange={(showAnkiExport) => update({ showAnkiExport })}
    >
      <span>Show Anki export in word study</span>
    </PreferenceSwitch>
  );
}
