import PreferenceSwitch from "./PreferenceSwitch";
import type { ReadingPreferences } from "../lib/readingPreferences";

const studyOptions = [
  {
    name: "automaticExamples",
    title: "Examples and explanations",
    description: "Show examples and an AI explanation when a word opens.",
    compact: "Automatically show examples and AI explanations",
  },
  {
    name: "fullStudyContext",
    title: "Use the episode for context",
    description: "Include the transcript with AI requests for this episode.",
    compact: "Use the episode transcript for AI context",
  },
] as const;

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
      {studyOptions.map(({ name, title, description, compact }) => (
        <PreferenceSwitch
          key={name}
          role="checkbox"
          inputFirst
          checked={!!prefs[name]}
          onChange={(checked) => update({ [name]: checked })}
        >
          {sheet ? (
            <span>
              {title}
              <small>{description}</small>
            </span>
          ) : (
            compact
          )}
        </PreferenceSwitch>
      ))}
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
