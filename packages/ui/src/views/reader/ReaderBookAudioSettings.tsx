import type { ReadingDocument, ReadingRecord } from "../../lib/reading";
import LoadingLabel from "../LoadingLabel";
import { ReaderAudioFilePicker } from "./ReaderAudioFilePicker";
import type { ReaderAudio } from "./useReaderAudio";

export function ReaderBookAudioSettings({
  source,
  progress,
  audioSource,
}: {
  source: ReadingDocument["source"];
  progress: ReadingRecord["progress"];
  audioSource: ReaderAudio;
}) {
  const {
    downloaded,
    url: audioUrl,
    syncing,
    syncEnabled,
    replace,
    cloudAudio,
    cacheAudio,
  } = audioSource;
  return (
    <>
      {!source && (
        <>
          <ReaderAudioFilePicker
            label="Replace audio on this device"
            replace={replace}
          />
          <button
            disabled={!audioUrl || syncing || !syncEnabled}
            onClick={() => void cloudAudio()}
          >
            {progress.audioFileId
              ? "Audio saved to Drive"
              : "Save audio to Drive"}
          </button>
        </>
      )}
      {source && (
        <>
          <p className="reading-small">
            {source.transcriptScope === "captured-only"
              ? "Captured transcript"
              : "Original subtitle transcript"}
            {" · "}
            {downloaded
              ? "On device"
              : source.audioCoverage === "partial"
                ? "Audio for some passages"
                : source.audioCoverage === "none"
                  ? "Text only"
                  : "Original episode audio"}
          </p>
          {!downloaded && (
            <button disabled={!audioUrl || syncing} onClick={cacheAudio}>
              {syncing ? (
                <LoadingLabel>Saving…</LoadingLabel>
              ) : (
                "Save episode audio offline"
              )}
            </button>
          )}
        </>
      )}
      {!source && !syncEnabled && (
        <small>
          Enable audio sync in Soak Settings to listen on your other devices.
        </small>
      )}
    </>
  );
}
