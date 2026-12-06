import type { ReadingPreferences } from "../lib/readingPreferences";

export default function ReaderStudySettings({
  prefs,
  update,
}: {
  prefs: ReadingPreferences;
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
        Automatically show examples and AI explanations
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!prefs.fullStudyContext}
          onChange={(e) => update({ fullStudyContext: e.target.checked })}
        />
        Use the episode transcript for AI context
      </label>
    </>
  );
}
