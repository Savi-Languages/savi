import { useLayoutEffect, useRef, useState } from "react";
import { startRecording, type Recording } from "../lib/chat/mic";
import { holdSelfAudio } from "../lib/selfAudio";
import { stopSpeaking } from "../lib/speech";
import {
  useOriginalLine,
  type OriginalLine,
} from "./immersion/useOriginalLine";
import "../coast/local-reply.css";

export default function LocalReply({
  pause,
  original,
  onAudioBusy,
  conversation = false,
}: {
  pause?: () => void;
  original?: OriginalLine | null;
  onAudioBusy?: (busy: boolean) => void;
  conversation?: boolean;
}) {
  const [status, show] = useState<
    "ready" | "waiting" | "recording" | "stopping" | "skipped"
  >("ready");
  const [error, fail] = useState("");
  const source = useOriginalLine(original, fail);
  const [clip, listen] = useState("");
  const [replaying, setReplaying] = useState(false);
  const capturing = status !== "ready" && status !== "skipped";
  const busy = capturing || replaying || source.playing;
  useLayoutEffect(() => {
    onAudioBusy?.(busy);
  }, [busy, onAudioBusy]);
  const url = useRef("");
  const recording = useRef<Recording>(undefined);
  const ticket = useRef(0);
  const audio = useRef<HTMLAudioElement>(null);
  const release = useRef<() => void>(undefined);
  function quiet() {
    setReplaying(false);
    release.current?.();
    release.current = undefined;
  }
  function dispose() {
    ticket.current++;
    source.stop();
    recording.current?.abort();
    recording.current = undefined;
    audio.current?.pause();
    quiet();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = "";
  }
  function discard(skip = false) {
    dispose();
    listen("");
    fail("");
    show(skip ? "skipped" : "ready");
  }
  // Pause playback before React detaches the audio element on a scene change.
  useLayoutEffect(() => {
    function leave() {
      stopSpeaking();
      discard();
    }
    function hidden() {
      if (document.hidden) leave();
    }
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      dispose();
    };
  }, []);
  async function stop() {
    const capture = recording.current;
    const id = ticket.current;
    if (!capture) return;
    show("stopping");
    try {
      const blob = await capture.stop();
      if (id !== ticket.current) return;
      if (!blob.size) throw Error();
      url.current = URL.createObjectURL(blob);
      listen(url.current);
    } catch {
      if (id === ticket.current) fail("No audio available. Try again or skip.");
    } finally {
      if (id === ticket.current) {
        recording.current = undefined;
        show("ready");
      }
    }
  }
  async function begin() {
    stopSpeaking();
    discard();
    pause?.();
    const id = ticket.current;
    show("waiting");
    try {
      const take = await startRecording({
        maxMs: 30000,
        onEnded() {
          if (id === ticket.current) void stop();
        },
        Recorder: MediaRecorder,
        isTypeSupported: (type) => MediaRecorder.isTypeSupported(type),
        getUserMedia: async (constraints) => {
          const stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (id !== ticket.current) {
            stream.getTracks().forEach((t) => t.stop());
            throw Error();
          }
          return stream;
        },
      });
      if (id !== ticket.current) {
        take.abort();
        return;
      }
      recording.current = take;
      show("recording");
    } catch {
      if (id !== ticket.current) return;
      show("ready");
      fail(
        conversation
          ? "Microphone unavailable. Say your reply without recording."
          : "Microphone unavailable. You can type or skip.",
      );
    }
  }
  return (
    <section className="coast-reply" aria-label="Private speaking practice">
      <h3>Say your reply</h3>
      {status === "skipped" ? (
        <button onClick={() => show("ready")}>Practice aloud</button>
      ) : (
        <>
          <p>
            {conversation
              ? "Recording is optional. Each take lasts up to 30 seconds and " +
                "stays in memory until you leave this turn."
              : "Record up to 30 seconds to hear yourself. Audio stays in " +
                "memory and is discarded when you leave. Feedback uses " +
                "typed text only."}
          </p>
          {status === "waiting" && (
            <p role="status">Waiting for microphone access…</p>
          )}
          {status === "recording" && <p role="status">Recording…</p>}
          {status === "stopping" && <p role="status">Finishing recording…</p>}
          {error && <p role="alert">{error}</p>}
          {original !== undefined && !source.available && (
            <p>Original audio unavailable. You can still record or type.</p>
          )}
          {clip && (
            <audio
              controls
              controlsList="nodownload"
              aria-label="Replay your reply"
              ref={audio}
              src={clip}
              onPlay={() => {
                stopSpeaking();
                source.stop();
                quiet();
                setReplaying(true);
                release.current = holdSelfAudio();
              }}
              onPause={quiet}
              onEnded={quiet}
              onError={() => {
                discard();
                fail("Couldn’t play this reply. Try again or skip.");
              }}
            />
          )}
          <div>
            {source.available && (
              <button
                disabled={status !== "ready"}
                onClick={() => {
                  if (source.playing) return source.stop();
                  stopSpeaking();
                  audio.current?.pause();
                  quiet();
                  fail("");
                  void source.play();
                }}
              >
                {source.playing ? "Stop original" : "Play original"}
              </button>
            )}
            {status === "ready" && (
              <button onClick={() => void begin()}>
                {clip ? "Try again" : "Record reply"}
              </button>
            )}
            {status === "recording" && (
              <button onClick={() => void stop()}>Stop recording</button>
            )}
            {(clip || status !== "ready") && (
              <button onClick={() => discard()}>Discard</button>
            )}
            <button onClick={() => discard(true)}>
              {conversation ? "Skip recording" : "Skip speaking"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
