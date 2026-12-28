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
      <label>
        <input
          type="checkbox"
          checked={!!prefs.automaticExamples}
          onChange={(e) => update({ automaticExamples: e.target.checked })}
        />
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
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!prefs.fullStudyContext}
          onChange={(e) => update({ fullStudyContext: e.target.checked })}
        />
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
      </label>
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
    <label>
      <input
        type="checkbox"
        checked={prefs.showAnkiExport === true}
        onChange={(event) =>
          update({ showAnkiExport: event.currentTarget.checked })
        }
      />
      <span>Show Anki export in word study</span>
    </label>
  );
}
