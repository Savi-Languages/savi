export function ReaderAudioFilePicker({
  label,
  replace,
}: {
  label: string;
  replace: (file: File | undefined) => Promise<void>;
}) {
  return (
    <label className="reading-file-button">
      {label}
      <input
        type="file"
        accept="audio/*,.m4a,.flac"
        onChange={(event) => void replace(event.target.files?.[0])}
      />
    </label>
  );
}
