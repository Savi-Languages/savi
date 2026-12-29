import { useEffect, useState, useRef } from "react";
import { formatDateTime, formatDuration } from "../lib/format";
import type { ReadingRecord } from "../lib/reading";
import type { ReadingRepository } from "../lib/readingRepository";
import BookCover from "./BookCover";
import ReadingDialog from "./ReadingDialog";
import "../coast/place.css";

export default function ReadingConflict({
  local: initial,
  repository,
  close,
  restore,
}: {
  local: ReadingRecord;
  repository: ReadingRepository;
  close(): void;
  restore(record: ReadingRecord): void;
}) {
  const excerpt = useRef<HTMLElement>(null);
  const [pair, setPair] = useState<{
    local: ReadingRecord;
    remote: ReadingRecord;
  }>();
  const local = pair?.local ?? initial;
  const remote = pair?.remote;
  const [choice, select] = useState<"device" | "cloud">();
  useEffect(() => {
    if (choice) excerpt.current?.scrollIntoView?.({ block: "nearest" });
  }, [choice]);
  const [attempt, load] = useState(0);
  const [loading, checking] = useState(true);
  const [busy, saving] = useState(false);
  const [issue, report] = useState("");
  useEffect(() => {
    let active = true;
    checking(true);
    repository.comparePlaces(initial.document).then(
      (copies) => {
        if (active) {
          setPair(copies);
          select(undefined);
          report("");
          checking(false);
        }
      },
      () => {
        if (active) {
          report("Could not load your cloud copy. Reconnect and retry.");
          checking(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [repository, initial.document, attempt]);
  async function apply() {
    if (!remote || !choice || busy || loading) return;
    saving(true);
    report("");
    try {
      restore(await repository.resolvePlace(local, remote, choice));
    } catch {
      report("Could not confirm your place. Refresh to check both copies.");
      saving(false);
    }
  }
  const preview =
    choice === "device" ? local : choice === "cloud" ? remote : undefined;
  return (
    <ReadingDialog
      title="Choose your place"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <button
          className="coast-sheet-done"
          disabled={busy || loading || !choice || !remote}
          onClick={apply}
        >
          {busy ? "Syncing…" : "Use selected position"}
        </button>
      }
    >
      <div className="place-choice">
        <div className="source-heading" data-coast-art="">
          <BookCover {...local.document} />
          <strong lang={local.document.lang}>
            {local.document.title}
            <small lang="en">Two devices saved different positions.</small>
          </strong>
        </div>
        {issue && (
          <div role="alert">
            {issue}
            <button
              disabled={busy || loading}
              onClick={() => {
                report("");
                checking(true);
                load(attempt + 1);
              }}
            >
              Refresh
            </button>
          </div>
        )}
        {loading && <p role="status">Checking progress…</p>}
        {remote &&
          (["device", "cloud"] as const).map((key) => {
            const record = key === "cloud" ? remote : local;
            const index = record.progress.sentence;
            const updated = record.progress.lastReadAtMs || record.updatedAtMs;
            const audio =
              record.progress.audioMs > 0 ||
              record.progress.audioFileId ||
              record.document.sentences[index]?.startMs !== undefined;
            return (
              <label key={key}>
                <span>
                  {key === "cloud" ? "Cloud copy" : "This device"}
                  {" · Passage "}
                  {index + 1}
                  <small>
                    {formatDateTime(updated)}
                    {audio &&
                      " · Audio " + formatDuration(record.progress.audioMs)}
                  </small>
                  <small lang={record.document.lang}>
                    {record.document.sentences[index]?.text}
                  </small>
                </span>
                <input
                  type="radio"
                  name="reading-position"
                  disabled={busy || loading}
                  checked={choice === key}
                  onChange={() => select(key)}
                />
              </label>
            );
          })}
        {preview && (
          <section
            ref={excerpt}
            className="coast-place-preview"
            aria-label="Position preview"
            aria-live="polite"
          >
            <strong>Passage {preview.progress.sentence + 1}</strong>
            {preview.document.sentences
              .slice(
                Math.max(0, preview.progress.sentence - 1),
                preview.progress.sentence + 2,
              )
              .map((line, i) => {
                const current =
                  Math.max(0, preview.progress.sentence - 1) + i ===
                  preview.progress.sentence;
                return (
                  <p key={i} lang={preview.document.lang}>
                    {current ? <b>{line.text}</b> : line.text}
                  </p>
                );
              })}
          </section>
        )}
        <p>
          The selected position will sync across devices. Bookmarks from both
          copies will be kept.
        </p>
      </div>
    </ReadingDialog>
  );
}
