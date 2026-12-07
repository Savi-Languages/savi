import { useEffect, useState } from "react";
import type { ReadingRepository } from "../lib/readingRepository";
import type { ReadingSummary } from "../lib/reading";

export default function ReadingAudioStatus({
  repository,
  book,
}: {
  repository: ReadingRepository;
  book: ReadingSummary;
}) {
  const [state, setState] = useState<
    "checking" | "local" | "missing" | "error"
  >("checking");
  useEffect(() => {
    if (book.source) return;
    let alive = true;
    setState("checking");
    void repository
      .hasAudio(book.id)
      .then((has) => {
        if (alive) setState(has ? "local" : "missing");
      })
      .catch(() => {
        if (alive) setState("error");
      });
    return () => {
      alive = false;
    };
  }, [repository, book.id, book.source]);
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
      {label}
    </span>
  );
}
