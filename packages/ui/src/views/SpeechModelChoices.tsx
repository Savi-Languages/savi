import {
  READING_MODELS,
  readingModelDescription,
} from "../lib/readingImportMedia";

export default function SpeechModelChoices({
  model,
  onChange,
}: {
  model: string;
  onChange: (id: string) => void;
}) {
  return (
    <>
      {READING_MODELS.map((m) => (
        <label className="coast-sheet-row" key={m.id}>
          <span>{m.label}</span>
          <input
            type="radio"
            name="speech-model"
            value={m.id}
            checked={model === m.id}
            onChange={() => onChange(m.id)}
          />
        </label>
      ))}
      <p className="reading-small">{readingModelDescription()}</p>
    </>
  );
}
