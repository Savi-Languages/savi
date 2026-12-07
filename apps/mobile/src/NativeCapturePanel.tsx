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
  type CaptureEntry,
  type CaptureStatus,
} from "./nativeCapture";
const time = (ms: number) =>
  `${Math.floor(ms / 60000)}:` +
  `${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
export default function NativeCapturePanel({ owner }: { owner: string }) {
  const ios = capturePlatform === "ios";
  const [open, setOpen] = useState(false),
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
  async function reviewEntry(entry: CaptureEntry) {
    await action(async () => {
      const abort = new AbortController();
      controller.current = abort;
      const file = await captureFile(
        owner,
        entry.id,
        abort.signal,
        entry.partNumber,
      );
      if (alive.current) setReview({ id: entry.id, file });
    });
  }
  return (
    <section>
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
      {open && !review && (
        <ReadingDialog title="Device audio" onClose={() => setOpen(false)}>
          <p>
            Start here, approve{" "}
            {ios ? "iOS’s broadcast prompt" : "Android’s prompt"}, then switch
            to the app you want to listen to. Savi saves playback audio on this
            device. Screen video and microphone audio are excluded.
          </p>
          <details className="reader-disclosure">
            <summary>Recording limits and controls</summary>
            <p className="reading-small">
              Recordings stay on this device. Record for up to four hours, saved
              as ten-minute parts that you can review separately. Some apps
              block audio capture; Savi’s own playback is excluded.{" "}
              {ios
                ? "Starting Savi playback stops recording. Stop from iOS’s " +
                  "broadcast indicator or return here to stop. iOS asks for " +
                  "broadcast permission; screen video is discarded."
                : "Stop in the notification tray if notifications are on, " +
                  "or return here to stop."}
            </p>
          </details>
          {state && !state.supported ? (
            <p>
              {ios
                ? "Device audio recording is unavailable in this installation."
                : "Device audio recording needs Android 10 or later."}{" "}
              You can still import audio files in Reading.
            </p>
          ) : state?.recording ? (
            <>
              <p role="status">
                Recording device audio · {time(state.durationMs)}
              </p>
              <button
                className="reading-primary"
                disabled={busy}
                onClick={() => void action(() => capture.stop({ owner }))}
              >
                Stop recording
              </button>
            </>
          ) : ios && state?.requesting ? (
            <>
              <p role="status">
                Waiting for {ios ? "iOS broadcast" : "Android recording"}{" "}
                consent…
              </p>
              <button
                disabled={busy}
                onClick={() => void action(() => capture.stop({ owner }))}
              >
                Cancel recording request
              </button>
            </>
          ) : (
            <button
              className="reading-primary"
              disabled={!state || busy || state.requesting}
              onClick={() => void action(() => capture.start({ owner }))}
            >
              {busy
                ? `Opening ${ios ? "iOS" : "Android"} consent…`
                : "Start recording"}
            </button>
          )}
          {(error || state?.error) && (
            <p role="alert">{error || state?.error}</p>
          )}
          <h3>Recordings on this device</h3>
          {!state?.entries.length && <p>No recordings yet.</p>}
          {state?.entries.map((entry) => (
            <article className="native-capture-entry" key={entry.id}>
              <strong>
                {new Date(entry.createdAt).toLocaleString()}
                {entry.partNumber ? ` · Part ${entry.partNumber}` : ""}
              </strong>
              <p>
                {entry.state === "recording"
                  ? "Recording"
                  : entry.state === "ready"
                    ? `${time(entry.durationMs)} · Ready for review`
                    : entry.state === "silent"
                      ? "No audible audio. The source may block capture or " +
                        "was not playing."
                      : entry.state === "interrupted"
                        ? "Interrupted before completion. Any recoverable " +
                          "audio remains here."
                        : entry.error || "Recording could not finish."}
              </p>
              {entry.state !== "recording" && (
                <div>
                  <button
                    disabled={busy || entry.state === "silent"}
                    onClick={() => void reviewEntry(entry)}
                  >
                    Review recording
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await repository.cache.put(
                          `account:${repository.scope}:import-draft:` +
                            `capture-${entry.id}`,
                          null,
                        );
                        await capture.remove({ owner, id: entry.id });
                      })
                    }
                  >
                    Delete recording
                  </button>
                </div>
              )}
            </article>
          ))}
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
            navigate({ page: "reading", bookId: id });
          }}
        />
      )}
    </section>
  );
}
