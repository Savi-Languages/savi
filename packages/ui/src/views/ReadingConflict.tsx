import { useEffect, useState } from "react";
import type { ReadingRecord } from "../lib/reading";
import type { ReadingRepository } from "../lib/readingRepository";
import BookCover from "./BookCover";
import ReadingDialog from "./ReadingDialog";
import "../coast/place.css";

export default function ReadingConflict({
  local,
  repository,
  close,
  restore,
}: {
  local: ReadingRecord;
  repository: ReadingRepository;
  close(): void;
  restore(record: ReadingRecord): void;
}) {
  const [remote, setRemote] = useState<ReadingRecord>();
  const [choice, select] = useState<"device" | "cloud">();
  const [attempt, load] = useState(0);
  const [busy, saving] = useState(false);
  const [issue, report] = useState("");
  useEffect(() => {
    let active = true;
    repository.previewProgress(local.document.id).then(
      (record) => {
        if (active) setRemote(record);
      },
      () => {
        if (active) report("Could not load your cloud copy.");
      },
    );
    return () => {
      active = false;
    };
  }, [repository, local.document.id, attempt]);
  async function apply() {
    if (!remote || !choice || busy) return;
    saving(true);
    try {
      restore(await repository.resolvePlace(local, remote, choice));
    } catch {
      setRemote(undefined);
      select(undefined);
      report("Could not confirm your place. Refresh to check both copies.");
      saving(false);
    }
  }
  return (
    <ReadingDialog
      title="Choose your place"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <button
          className="coast-sheet-done"
          disabled={busy || !choice || !remote}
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
        {issue ? (
          <div role="alert">
            {issue}
            <button
              onClick={() => {
                report("");
                load(attempt + 1);
              }}
            >
              Refresh
            </button>
          </div>
        ) : !remote ? (
          <p role="status">Checking progress…</p>
        ) : (
          (["device", "cloud"] as const).map((key) => {
            const record = key === "cloud" ? remote : local;
            const index = record.progress.sentence;
            return (
              <label key={key}>
                <span>
                  {key === "cloud" ? "Cloud copy" : "This device"}
                  {" · Passage "}
                  {index + 1}
                  <small lang={record.document.lang}>
                    {record.document.sentences[index]?.text}
                  </small>
                </span>
                <input
                  type="radio"
                  name="reading-position"
                  disabled={busy}
                  checked={choice === key}
                  onChange={() => select(key)}
                />
              </label>
            );
          })
        )}
        <p>
          The selected position will sync across devices. Bookmarks from both
          copies will be kept.
        </p>
      </div>
    </ReadingDialog>
  );
}
