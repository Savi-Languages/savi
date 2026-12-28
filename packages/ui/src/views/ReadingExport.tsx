import { useRef, useState } from "react";
import type { FileExport } from "../lib/fileExport";
import type { ReadingRecord } from "../lib/reading";
import { readingFile } from "../lib/readingExport";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../lib/readingRepository";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import "../coast/subtitles.css";
import "../coast/reading-export.css";

export default function ReadingExport({
  record,
  repository,
  onReady,
  onClose,
}: {
  record: ReadingRecord;
  repository: ReadingRepository;
  onReady: (file: FileExport) => void;
  onClose: () => void;
}) {
  const [json, format] = useState(false);
  const [english, includeEnglish] = useState(false);
  const [marks, includeMarks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const cancelled = useRef(false);
  const doc = record.document;
  async function prepare() {
    setBusy(true);
    report("");
    try {
      const lines = english
        ? await new ReadingStudyCache(repository).bookTranslations(doc)
        : undefined;
      if (cancelled.current) return;
      if (readingAccountScope() !== repository.scope) throw Error();
      if (lines && !lines.size) {
        report(
          "No English translations saved for this book. " +
            "Turn off translations to export the original.",
        );
        return;
      }
      onReady(readingFile(record, json, marks, lines));
    } catch {
      report("Couldn’t prepare this file. Reopen the book and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <ReadingDialog
      title="Export a reading"
      onClose={() => {
        cancelled.current = true;
        onClose();
      }}
      footer={
        <button disabled={busy} className="coast-sheet-done" onClick={prepare}>
          <Icon name="share" size={18} />
          {busy ? "Preparing file…" : "Save or share"}
        </button>
      }
    >
      <div className="reading-export">
        <div className="audio-cover">
          <div className="book-landscape" />
          <strong>
            <span lang={doc.lang}>{doc.title}</span>
            <small>
              {doc.sentences.length}{" "}
              {doc.sentences.length === 1 ? "passage" : "passages"}
            </small>
          </strong>
        </div>
        <label className="subtitle-pref">
          Format
          <select
            aria-label="Format"
            disabled={busy}
            value={json ? "json" : "text"}
            onChange={(event) => format(event.target.value === "json")}
          >
            <option value="text">Text</option>
            <option value="json">JSON</option>
          </select>
        </label>
        <label className="subtitle-pref">
          Include English translations
          <input
            type="checkbox"
            role="switch"
            disabled={busy}
            checked={english}
            onChange={(event) => {
              includeEnglish(event.target.checked);
              report("");
            }}
          />
        </label>
        <label className="subtitle-pref">
          Include bookmarks
          <input
            type="checkbox"
            role="switch"
            disabled={busy}
            checked={marks}
            onChange={(event) => includeMarks(event.target.checked)}
          />
        </label>
        <p>This saves a local copy. Audio isn’t included.</p>
        {english && (
          <p>Only English translations saved on this device are included.</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </ReadingDialog>
  );
}
