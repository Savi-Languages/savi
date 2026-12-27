import ReadingDialog from "./ReadingDialog";
import { useRef, useState } from "react";
import { ToolRow } from "../coast/ToolRow";
import { navigate } from "../lib/navigation";
import type { ReadingRecord } from "../lib/reading";

export default function BookAudio({
  record,
  audio,
  resolving,
  remove,
  restore,
  replace,
  sync,
  enabled,
  busy,
}: {
  record: ReadingRecord;
  audio: boolean;
  resolving?: boolean;
  remove(): Promise<void>;
  restore(): void;
  replace(file: File | undefined): Promise<void>;
  sync(): Promise<void>;
  enabled: boolean;
  busy: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const { title, lang, sentences } = record.document;
  const total = sentences.length;
  const timed = sentences.filter((s) => s.startMs !== undefined).length;
  const count = audio ? timed || total : 0;
  const saved = !!record.progress.audioFileId;
  return (
    <section className="book-audio">
      <div className="audio-cover">
        <div className="book-landscape" />
        <strong>
          <span lang={lang}>{title}</span>
          <small>
            {!audio
              ? resolving
                ? "Loading audio…"
                : "No audio on this device"
              : saved
                ? "Drive audio"
                : "Local audio"}
          </small>
        </strong>
      </div>
      <div className="book-meter">
        <strong>
          Audio coverage{" "}
          <span>
            {count} / {total}
          </span>
        </strong>
        <progress aria-label="Audio coverage" max={total || 1} value={count} />
        <p>
          {!audio
            ? "Add a file to listen."
            : !timed
              ? "Estimated passage timings."
              : timed === total
                ? "Every passage has audio."
                : "Some passages have audio."}
        </p>
      </div>
      <input
        type="file"
        hidden
        ref={picker}
        accept="audio/*,.m4a,.flac"
        aria-label="Replace audio on this device"
        onChange={(e) => {
          void replace(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <ToolRow
        icon="book"
        title={audio ? "Replace audio" : "Add audio"}
        detail="Select a file on this device."
        disabled={busy}
        select={() => picker.current?.click()}
      />
      <p>
        Audio stays on this device until you save a copy to Drive. Without
        timings, Soak estimates the position of each passage.
      </p>
      <h3>Audio sync</h3>
      {audio && (
        <ToolRow
          icon="trash"
          title="Remove download"
          detail="Keep the book in your library"
          disabled={busy}
          select={() => setConfirm(true)}
        />
      )}
      {confirm && (
        <ReadingDialog
          title="Remove download?"
          onClose={() => setConfirm(false)}
          footer={
            <div className="coast-removal">
              <button onClick={() => setConfirm(false)}>Keep</button>
              <button
                className="confirm"
                disabled={busy}
                onClick={() => {
                  setConfirm(false);
                  void remove();
                }}
              >
                Remove audio
              </button>
            </div>
          }
        >
          <p>
            {saved
              ? "This removes the device copy. Your Drive file stays in place."
              : "This audio is only on this device. You’ll need the original " +
                "file to listen again."}{" "}
            Your book, saved passages and progress will stay in Soak.
          </p>
        </ReadingDialog>
      )}
      {saved && !audio && enabled && (
        <ToolRow
          icon="download"
          title="Download from Drive"
          disabled={busy}
          select={restore}
        />
      )}
      <div className="reader-study-prefs">
        <label>
          <span>
            Store audio in Drive
            <small>
              {saved
                ? "Saved to Drive"
                : !enabled
                  ? "Requires an active Drive connection."
                  : !audio
                    ? "Add audio to this device first."
                    : busy
                      ? "Please wait…"
                      : "Keep a copy in Drive."}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Store audio in Drive"
            checked={saved}
            disabled={!audio || busy || !enabled || saved}
            onChange={() => void sync()}
          />
        </label>
      </div>
      <ToolRow
        icon="cloud"
        title="Audio sync"
        disabled={busy}
        select={() => navigate({ page: "settings", drive: true })}
      />
    </section>
  );
}
