import { useState } from "react";
import type { previewVocabulary } from "../lib/vocabularySetup";

export type ImportPreview = Awaited<ReturnType<typeof previewVocabulary>>;
const pageSize = 12;

export function VocabularyImportSummary({
  preview,
  cancel,
}: {
  preview: ImportPreview;
  cancel: () => void;
}) {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const { entries, unit, mature, known, inProgress, duplicates, excluded } =
    preview;
  const pages = Math.ceil(entries.length / pageSize);
  const start = page * pageSize;
  return (
    <section className="vocab-preview" aria-label="Import preview">
      <p>New targets · {mature.length}</p>
      <p>Already known · {known}</p>
      <p>In progress · {inProgress}</p>
      <p>Duplicate targets · {duplicates}</p>
      <p>
        Unsupported or ineligible {unit} · {excluded}
      </p>
      {entries.length > 0 && (
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>Review each entry ({entries.length})</summary>
          {expanded && (
            <ol start={start + 1} aria-label="Source entries">
              {entries.slice(start, start + pageSize).map((row, index) => (
                <li key={start + index}>
                  <small>
                    {unit === "lines" ? "Line " : "Note "}
                    {row.source}
                    {row.card ? " · Card " + row.card : ""}
                  </small>
                  {row.word && <strong lang="ja">{row.word}</strong>}
                  <span>
                    {row.reason ?? "New"}
                    {row.days ? " · " + row.days + " days" : ""}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {pages > 1 && (
            <div className="flex items-center justify-between">
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                Earlier entries
              </button>
              <span aria-live="polite">
                {page + 1} / {pages}
              </span>
              <button
                disabled={page + 1 === pages}
                onClick={() => setPage(page + 1)}
              >
                Later entries
              </button>
            </div>
          )}
        </details>
      )}
      <small>
        Only checked words in the selected range will be marked known. Your
        file, notes and review schedules stay unchanged.
      </small>
      <button onClick={cancel}>Cancel import</button>
    </section>
  );
}
