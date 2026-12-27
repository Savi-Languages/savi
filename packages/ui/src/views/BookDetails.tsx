import { ToolRow } from "../coast/ToolRow";
import { languageLabel } from "../coast/languageLabel";
import type { ReadingRecord } from "../lib/reading";
import Icon from "./Icon";
import "../coast/book-details.css";
export default function BookDetails({
  record,
  index,
  known,
  audio,
  duration,
  open,
  close,
  archive,
}: {
  record: ReadingRecord;
  index: number;
  known: number | null;
  audio: boolean;
  duration: string;
  open(name: string): void;
  close(): void;
  archive(): void;
}) {
  const doc = record.document;
  const total = doc.sentences.length;
  const { finished } = record.progress;
  const value = finished ? 100 : Math.round((index * 100) / Math.max(1, total));
  return (
    <section className="book-overview">
      <div className="book-landscape" />
      <h1 lang={doc.lang}>{doc.title}</h1>
      <p>
        {[
          doc.author,
          languageLabel(doc.lang),
          known !== null ? known + "% known" : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <button className="coast-sheet-done" onClick={close}>
        <Icon name="forward" /> Continue
      </button>
      <div className="book-meter">
        <strong>
          Reading progress <span>{value}%</span>
        </strong>
        <progress aria-label="Reading progress" max={100} value={value} />
        <p>
          Passage {index + 1} of {total.toLocaleString()}
          {duration ? " · " + duration + " of audio" : ""}
        </p>
      </div>
      <ToolRow
        title="Audiobook"
        icon="headphones"
        detail={audio ? "Audio available" : "Add or link audio"}
        select={() => open("Audiobook")}
      />
      <ToolRow
        title="Export text"
        icon="download"
        select={() => open("Export text")}
      />
      <ToolRow
        title={finished ? "Mark as reading" : "Mark as finished"}
        icon="check"
        select={() => open("Reading progress")}
      />
      <ToolRow title="Archive book" icon="library" select={archive} />
      <p>
        Archiving hides this title and keeps your progress. Restore it from
        Archived in your library.
      </p>
    </section>
  );
}
