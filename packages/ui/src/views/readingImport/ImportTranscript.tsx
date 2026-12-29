import TranscriptClip from "../TranscriptClip";
import { type ReadingDocument } from "../../lib/reading";
import type { RefObject } from "react";

export function ImportTranscript({
  title,
  document,
  count,
  audio,
  busy,
  clips,
  correct,
}: {
  title: string;
  document: ReadingDocument;
  count: number;
  audio: File | null;
  busy: boolean;
  clips: RefObject<HTMLAudioElement | null>;
  correct(index: number, text: string): void;
}) {
  return (
    <section className="coast-transcript" aria-label="Transcript preview">
      <p>
        {title || document.title} · {count}{" "}
        {count === 1 ? "passage" : "passages"}
      </p>
      <p>Edits stay in the local draft until you save.</p>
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
            <TranscriptClip
              file={audio}
              start={sentence.startMs}
              end={sentence.endMs ?? document.sentences[index + 1]?.startMs}
              number={index + 1}
              disabled={busy}
              group={clips}
            />
          )}
        </div>
      ))}
    </section>
  );
}
