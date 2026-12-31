import { RecordingPreview } from "@ui/views/TranscriptClip";
import type { CaptureEntryPoint } from "@ui/views/AddToSoak";
import "../../../packages/ui/src/coast/device-audio.css";
import Icon from "../../../packages/ui/src/views/Icon";
import { useEffect, useMemo, useRef, useState } from "react";
import ReadingDialog from "../../../packages/ui/src/views/ReadingDialog";
import ReadingImport from "../../../packages/ui/src/views/ReadingImport";
import { ReadingRepository } from "@ui/lib/readingRepository";
import { useAppLang } from "../../../packages/ui/src/lib/appLang";
import { navigate } from "../../../packages/ui/src/lib/navigation";
import {
  capture,
  captureFile,
  capturePlatform,
  SilentRecording,
  type CaptureEntry,
  type CaptureStatus,
} from "./nativeCapture";
const recordingState: Record<CaptureEntry["state"], string> = {
  ready: "Ready",
  interrupted: "Recoverable",
  silent: "No audible audio",
  recording: "Recording",
  error: "Recording failed",
};

const time = (ms: number) =>
  `${Math.floor(ms / 60000)}:` +
  `${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
function PartPreview({
  owner,
  item,
  onSilent,
}: {
  owner: string;
  item: CaptureEntry;
  onSilent: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [error, fail] = useState(false);
  const [loading, setLoading] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  async function load() {
    job.current?.abort();
    const ctrl = new AbortController();
    job.current = ctrl;
    setLoading(true);
    fail(false);
    try {
      const result = await captureFile(
        owner,
        item.id,
        ctrl.signal,
        item.partNumber,
        item.state,
      );
      if (!ctrl.signal.aborted) setFile(result);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof SilentRecording) onSilent();
      else fail(true);
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }
  if (file) return <RecordingPreview file={file} />;
  return (
    <>
      {error && (
        <p role="alert">
          This part may be missing or incomplete. Retry or choose another part.
        </p>
      )}
      <button type="button" disabled={loading} onClick={() => void load()}>
        {loading ? "Opening…" : error ? "Retry preview" : "Preview recording"}
      </button>
    </>
  );
}

export default function NativeCapturePanel({
  owner,
  entry,
}: {
  owner: string;
  entry?: CaptureEntryPoint;
}) {
  const [prompt, setPrompt] = useState(false);
  const [parts, setParts] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [silent, setSilent] = useState(() => new Set<string>());
  function markSilent(id: string) {
    setSilent((ids) => new Set(ids).add(id));
  }
  const [pending, remove] = useState<CaptureEntry | null>(null);
  const partMs = 600000;
  const ios = capturePlatform === "ios";
  const [open, setOpen] = useState(!!entry),
    [state, setState] = useState<CaptureStatus | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [review, setReview] = useState<{ id: string; file: File } | null>(null);
  const lang = useAppLang(),
    controller = useRef<AbortController | null>(null),
    alive = useRef(true);
  const repository = useMemo(() => new ReadingRepository(), [owner]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  async function refresh() {
    try {
      const next = await capture.status({ owner });
      if (alive.current) setState(next);
    } catch (e) {
      if (alive.current) setError(String(e));
    }
  }
  useEffect(() => {
    void refresh();
    if (!open && !state?.recording) return;
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, [owner, open, state?.recording]);
  async function action(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function cancelReview() {
    if (!controller.current) return;
    controller.current.abort();
    controller.current = null;
    setBusy(false);
  }
  async function reviewEntry(entry: CaptureEntry) {
    if (busy || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    try {
      const file = await captureFile(
        owner,
        entry.id,
        abort.signal,
        entry.partNumber,
        entry.state,
      );
      if (!abort.signal.aborted) setReview({ id: entry.id, file });
    } catch (e) {
      if (abort.signal.aborted) return;
      if (e instanceof SilentRecording) markSilent(entry.id);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current && controller.current === abort) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section>
      {!entry && (
        <button
          className="settings-entry"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Icon name="waveform" size={20} />
          <span>
            {state?.recording
              ? `Recording · ${time(state.durationMs)} · Open controls`
              : "Record device audio"}
          </span>
        </button>
      )}
      {open && !review && (
        <ReadingDialog
          title={
            state?.recording
              ? "Recording"
              : parts
                ? "Recording parts"
                : "Device audio"
          }
          page
          onClose={() => {
            cancelReview();
            setSelected(null);
            if (parts) setParts(false);
            else if (entry) entry.back();
            else setOpen(false);
          }}
        >
          <div className="device-sound">
            {state?.recording ? (
              <div className="sound-live">
                <strong>● Recording device audio</strong>
                <output>
                  {new Date(state.durationMs).toISOString().slice(11, 19)}
                </output>
                <progress
                  aria-label="Current part"
                  value={state.durationMs % partMs}
                  max={partMs}
                />
                <p>
                  Part {Math.min(24, 1 + Math.floor(state.durationMs / partMs))}
                  {" of 24"}
                  {" · "}Saved every 10 minutes
                </p>
                <small>
                  {ios
                    ? "Use the broadcast indicator or return here to stop."
                    : "Use the recording notification or return here to stop."}
                </small>
                <button
                  className="coast-sheet-done sound-stop"
                  disabled={busy}
                  onClick={() => void action(() => capture.stop({ owner }))}
                >
                  Stop recording
                </button>
                <button
                  onClick={() => (entry ? entry.finish() : setOpen(false))}
                >
                  Continue in background
                </button>
              </div>
            ) : (
              !parts && (
                <>
                  <section className="sound-intro">
                    <Icon name="waveform" size={36} />
                    <h3>Playback audio only</h3>
                    <p>
                      {ios
                        ? "Start recording, then switch " +
                          "to the app you want to capture."
                        : "Approve the Android prompt, then switch " +
                          "to the app you want to capture. Stop here " +
                          "or in the notification tray."}
                    </p>
                    {state && !state.supported ? (
                      <p>
                        {ios
                          ? "Recording is unavailable in this installation."
                          : "Device audio needs Android 10 or later."}{" "}
                        Import an audio file in Reading instead.
                      </p>
                    ) : state?.requesting ? (
                      <>
                        <p role="status">Waiting for system permission…</p>
                        {ios && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              void action(() => capture.stop({ owner }))
                            }
                          >
                            Cancel recording request
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        className="coast-sheet-done"
                        disabled={!state || busy}
                        onClick={() => setPrompt(true)}
                      >
                        <Icon name="waveform" /> Record device audio
                      </button>
                    )}
                  </section>
                  <details>
                    <summary className="coast-sheet-row">
                      <Icon name="privacy" />
                      <span>
                        Limits and privacy
                        <small>10-minute parts · Up to 4 hours</small>
                      </span>
                      <Icon name="chevronRight" size={16} />
                    </summary>
                    <p>
                      Recordings stay on this device. Some apps block capture.
                      Soak’s own audio is excluded.{" "}
                      {ios && "Playing audio in Soak stops recording."}
                    </p>
                  </details>
                  <aside className="sound-privacy">
                    <Icon name="info" size={18} />
                    <span>
                      Soak saves playback audio only. No screen video or
                      microphone audio is saved.
                    </span>
                  </aside>
                </>
              )
            )}
            {(error || state?.error) && (
              <p role="alert">{error || state?.error}</p>
            )}
            {!state?.recording && (
              <>
                <div className="sound-index">
                  <h3>{parts ? "All parts" : "On this device"}</h3>
                  {!parts && !!state?.entries.length && (
                    <button onClick={() => setParts(true)}>
                      All parts <Icon name="chevronRight" size={16} />
                    </button>
                  )}
                </div>
                {!state?.entries.length && <p>No recordings yet.</p>}
                {state?.entries.slice(0, parts ? undefined : 3).map((item) => {
                  const entry: CaptureEntry = silent.has(item.id)
                    ? { ...item, state: "silent" }
                    : item;
                  const title = new Date(entry.createdAt).toLocaleString();
                  return (
                    <article key={entry.id}>
                      <button
                        className="coast-sheet-row"
                        aria-expanded={entry.id === selected}
                        onClick={() => {
                          cancelReview();
                          setSelected(entry.id === selected ? null : entry.id);
                          setParts(true);
                        }}
                      >
                        <Icon
                          name={entry.state === "silent" ? "muted" : "waveform"}
                        />
                        <span>
                          {title}
                          <small>
                            {entry.partNumber
                              ? "Part " + entry.partNumber + " · "
                              : ""}
                            {time(entry.durationMs)} ·{" "}
                            {recordingState[entry.state]}
                          </small>
                        </span>
                      </button>
                      {entry.id === selected && entry.state !== "recording" && (
                        <>
                          {entry.state !== "silent" &&
                            !pending &&
                            !busy &&
                            !prompt &&
                            parts &&
                            !state.requesting && (
                              <PartPreview
                                key={JSON.stringify([owner, entry.id])}
                                owner={owner}
                                item={entry}
                                onSilent={() => markSilent(entry.id)}
                              />
                            )}
                          {entry.state === "silent" && (
                            <p role="alert">
                              No audible audio. Check playback or try another
                              source.
                            </p>
                          )}
                          {entry.state === "interrupted" && (
                            <p>
                              Interrupted before completion. Recoverable audio
                              remains on this device.
                            </p>
                          )}
                          {item.state === "error" && (
                            <p>{item.error || "Recording could not finish."}</p>
                          )}
                          <button
                            className="coast-sheet-done"
                            disabled={busy || entry.state === "silent"}
                            onClick={() => void reviewEntry(entry)}
                          >
                            Review recording
                          </button>
                          <button
                            disabled={busy}
                            className="sound-delete"
                            onClick={() => remove(entry)}
                          >
                            Delete recording
                          </button>
                        </>
                      )}
                    </article>
                  );
                })}
              </>
            )}
          </div>
          {prompt && (
            <ReadingDialog
              title={ios ? "iOS permission" : "Android permission"}
              onClose={() => setPrompt(false)}
            >
              <section className="capture-permission">
                <Icon name="waveform" />
                <h3>Share playback audio with Soak?</h3>
                <p>
                  {ios ? "iOS" : "Android"} will ask for permission before
                  recording starts. Then switch to the app you want to record.
                </p>
                <strong>
                  <Icon name="waveform" /> Soak · Playback audio only
                </strong>
                <p>
                  Soak discards screen video and excludes microphone audio.
                  {ios
                    ? " Stop recording from Control Center."
                    : " Stop recording from the notification."}
                </p>
              </section>
              <button
                className="coast-sheet-done"
                disabled={busy || !!state?.requesting}
                onClick={() => {
                  setPrompt(false);
                  void action(() => capture.start({ owner }));
                }}
              >
                Continue to {ios ? "iOS" : "Android"}
              </button>
              <button className="sound-cancel" onClick={() => setPrompt(false)}>
                Cancel request
              </button>
            </ReadingDialog>
          )}
          {pending && (
            <ReadingDialog
              title="Delete recording?"
              sheet
              onClose={() => {
                if (!busy) remove(null);
              }}
            >
              <p>
                This removes the audio and unfinished import from this device.
                This cannot be undone.
              </p>
              {error && <p role="alert">{error}</p>}
              <button
                className="coast-sheet-done sound-stop"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    await capture.remove({ owner, id: pending.id });
                    remove(null);
                    await repository.cache.put(
                      `account:${repository.scope}:import-draft:` +
                        "capture-" +
                        pending.id,
                      null,
                    );
                  })
                }
              >
                Delete permanently
              </button>
              <button
                className="sound-cancel"
                disabled={busy}
                onClick={() => remove(null)}
              >
                Keep recording
              </button>
            </ReadingDialog>
          )}
        </ReadingDialog>
      )}
      {open && review && (
        <ReadingImport
          key={review.id}
          repository={repository}
          lang={lang}
          initialAudio={review.file}
          origin="device-capture"
          draftId={"capture-" + review.id}
          heading="Review recording"
          onClose={() => setReview(null)}
          onAdded={(id) => {
            setReview(null);
            setOpen(false);
            entry?.finish();
            navigate({ page: "reading", bookId: id });
          }}
        />
      )}
    </section>
  );
}
