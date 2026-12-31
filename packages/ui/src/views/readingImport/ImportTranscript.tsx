import { RecordingPreview, type PreviewHandle } from "../TranscriptClip";
import Icon from "../Icon";
import { type ReadingDocument } from "../../lib/reading";
import { useRef, useState } from "react";

export function ImportTranscript({
  title,
  document,
  count,
  audio,
  busy,
  correct,
}: {
  title: string;
  document: ReadingDocument;
  count: number;
  audio: File | null;
  busy: boolean;
  correct(index: number, text: string): void;
}) {
  const clips = useRef<PreviewHandle>(null);
  const [playingRow, setPlayingRow] = useState<number | null>(null);
  return (
    <section
      className="coast-transcript"
      aria-label="Transcript preview"
      onMouseDown={(event) => {
        // Listen while typing without dismissing the keyboard or changing
        // the selection. Cancelling pointerdown can swallow WebKit taps.
        const field = event.currentTarget.ownerDocument.activeElement;
        if (
          event.button === 0 &&
          field instanceof HTMLTextAreaElement &&
          event.currentTarget.contains(field) &&
          event.target instanceof Element &&
          event.target.closest("button")
        )
          event.preventDefault();
      }}
    >
      <p>
        {title || document.title} · {count}{" "}
        {count === 1 ? "passage" : "passages"}
      </p>
      <p>Edits stay in the local draft until you save.</p>
      {audio && !busy && (
        <RecordingPreview ref={clips} file={audio} onRow={setPlayingRow} />
      )}
      {document.sentences.map((sentence, index) => (
        <div key={index}>
          <label>
            Passage {index + 1}
            <textarea
              aria-label={
                `Passage ${index + 1}` +
                (sentence.startMs === undefined
                  ? ""
                  : ` · ${(sentence.startMs / 1000).toFixed(1)}s`)
              }
              value={sentence.text}
              disabled={busy}
              rows={2}
              maxLength={10000}
              onChange={(event) => correct(index, event.target.value)}
            />
          </label>
          {audio && sentence.startMs !== undefined && (
            <button
              type="button"
              aria-label={
                (playingRow === index + 1 ? "Pause" : "Play") +
                " passage " +
                (index + 1)
              }
              disabled={busy}
              onClick={() =>
                clips.current?.passage({
                  row: index + 1,
                  start: sentence.startMs!,
                  end: sentence.endMs ?? document.sentences[index + 1]?.startMs,
                })
              }
            >
              <Icon
                name={playingRow === index + 1 ? "pause" : "play"}
                size={16}
              />
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
