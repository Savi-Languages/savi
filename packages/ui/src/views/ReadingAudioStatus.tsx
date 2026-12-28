import LoadingLabel from "./LoadingLabel";
import type { ReadingSummary } from "../lib/reading";

export type LocalReadingAudio = ReadonlySet<string> | "checking" | "error";

export default function ReadingAudioStatus({
  localAudio,
  book,
}: {
  localAudio: LocalReadingAudio;
  book: ReadingSummary;
}) {
  if (book.source)
    return (
      <span className="reading-audio-status">
        {book.source.transcriptScope === "captured-only"
          ? "Captured transcript · "
          : ""}
        {book.source.audioCoverage === "partial"
          ? "Audio for some passages"
          : book.source.audioCoverage === "none"
            ? "Text only"
            : "Original episode audio"}
      </span>
    );
  const state =
    typeof localAudio === "string"
      ? localAudio
      : localAudio.has(book.id)
        ? "local"
        : "missing";
  const label =
    state === "checking"
      ? "Checking audio…"
      : state === "local"
        ? "Audio on this device"
        : state === "error"
          ? "Audio status unavailable"
          : book.progress.audioFileId
            ? "Audio linked from Drive"
            : book.durationMs
              ? "Audio needed"
              : "Text only";
  return (
    <span
      className={
        "reading-audio-status " +
        (state === "missing" && book.durationMs && !book.progress.audioFileId
          ? "needs-audio"
          : "")
      }
    >
      {state === "checking" ? <LoadingLabel>{label}</LoadingLabel> : label}
    </span>
  );
}
