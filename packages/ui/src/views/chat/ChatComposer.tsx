// How the learner acts: say something, or do something.
//
// The two modes are the founder's, and the split is not cosmetic. SPEECH is
// the exercise — target language, and the one thing worth transcribing. A
// non-verbal ACTION ("hand over the passport") is written in the narration
// language and is text-only, because running it through speech-to-text would
// turn a stage direction into garbled dialogue. Switching between them is one
// tap, because a scene stalls the moment acting in it feels like paperwork.
//
// They are modes, not walls: real beats often do both at once — waving while
// you greet someone. Say mode carries an optional second line for that, so
// the pair arrives as ONE turn. Sending them separately made the NPC answer
// the greeting before the wave existed, which is not how it happened.

import { useRef, useState } from "react";
import { describeError } from "../../lib/api";
import { api } from "../../lib/instances";
import { startRecording, MicError } from "../../lib/chat/mic";
import type { Recording } from "../../lib/chat/mic";
import { canSpeak } from "./chatPresentation";
import type { LearnerAct } from "../../lib/chat/types";

interface Props {
  lang: string;
  busy: boolean;
  sttAvailable: boolean;
  speakByDefault: boolean;
  onAct(act: LearnerAct): void;
  onAskHow(intent: string): void;
  /** The deployment has no speech provider — stop offering the microphone. */
  onSttUnavailable(): void;
}

export default function ChatComposer({
  lang,
  busy,
  sttAvailable,
  speakByDefault,
  onAct,
  onAskHow,
  onSttUnavailable,
}: Props) {
  const [mode, setMode] = useState<"speech" | "action">("speech");
  const [text, setText] = useState("");
  const [did, setDid] = useState("");
  const [alsoDoing, setAlsoDoing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const active = useRef<Recording | null>(null);

  const submit = () => {
    const value = text.trim();
    if (value === "" || busy) return;
    const alongside = mode === "speech" ? did.trim() : "";
    onAct(
      (alongside === ""
        ? { mode, text: value }
        : { mode: "speech", text: value, did: alongside }) as LearnerAct,
    );
    setText("");
    setDid("");
    setAlsoDoing(false);
  };

  const startMic = async () => {
    setMicError(null);
    try {
      active.current = await startRecording({
        getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
        Recorder: MediaRecorder,
        isTypeSupported: (t) => MediaRecorder.isTypeSupported(t),
      });
      setRecording(true);
    } catch (e) {
      setMicError(e instanceof MicError ? e.message : describeError(e));
    }
  };

  const stopMic = async () => {
    const rec = active.current;
    active.current = null;
    setRecording(false);
    if (!rec) return;
    try {
      const blob = await rec.stop();
      const res = await api.transcribe(blob, lang);
      // Into the box, not straight out. An STT slip the learner cannot fix
      // before sending is worse than typing the sentence themselves.
      setText((prev) => (prev ? `${prev} ${res.text}` : res.text));
    } catch (e) {
      // 501 is not a transient failure: this deployment has no speech
      // provider, so hide the microphone rather than let it fail again.
      if ((e as { status?: number })?.status === 501) {
        onSttUnavailable();
        setMicError("Speaking isn't available here — type your turn instead.");
      } else {
        setMicError(describeError(e));
      }
    }
  };

  const placeholder =
    mode === "speech" ? "Say something…" : "Describe what you do — hand over your passport…";

  return (
    <div className="flex flex-col gap-2 border-t border-border bg-bg pt-3">
      <div className="flex items-center gap-1 text-sm">
        <ModeTab active={mode === "speech"} onClick={() => setMode("speech")}>
          Say
        </ModeTab>
        <ModeTab active={mode === "action"} onClick={() => setMode("action")}>
          Do
        </ModeTab>
        {mode === "speech" && !alsoDoing && (
          <button
            type="button"
            onClick={() => setAlsoDoing(true)}
            className="min-h-9 rounded-[10px] px-2 text-sm text-muted transition-colors hover:text-accent"
          >
            + and do
          </button>
        )}
        {mode === "speech" && (
          <button
            type="button"
            onClick={() => onAskHow(text.trim())}
            disabled={busy}
            className="ml-auto text-xs text-muted transition-colors hover:text-accent disabled:opacity-50"
          >
            How do I say…?
          </button>
        )}
      </div>

      {micError !== null && <p className="text-sm text-danger">{micError}</p>}

      {mode === "speech" && alsoDoing && (
        <div className="flex items-center gap-2">
          <input
            value={did}
            onChange={(e) => setDid(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="…while you — wave, hand over the ticket…"
            disabled={busy}
            className="min-h-11 flex-1 rounded-md border border-border bg-surface px-3 py-2 text-sm italic text-text placeholder:text-muted disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => {
              setAlsoDoing(false);
              setDid("");
            }}
            aria-label="Drop the action"
            className="min-h-9 rounded-[10px] px-2 text-sm text-muted transition-colors hover:text-danger"
          >
            ✕
          </button>
        </div>
      )}

      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends, shift+enter breaks the line — the convention
            // everywhere else a person types a sentence at somebody.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          placeholder={placeholder}
          disabled={busy}
          className="min-h-11 flex-1 resize-none rounded-md border border-border bg-surface px-3 py-2 text-[15px] text-text placeholder:text-muted disabled:opacity-50"
        />
        {canSpeak(mode, sttAvailable) && (
          <button
            type="button"
            onMouseDown={startMic}
            onMouseUp={stopMic}
            onMouseLeave={() => recording && stopMic()}
            onTouchStart={(e) => {
              e.preventDefault();
              startMic();
            }}
            onTouchEnd={(e) => {
              e.preventDefault();
              stopMic();
            }}
            aria-label={recording ? "Release to send" : "Hold to speak"}
            className={
              "min-h-11 rounded-[10px] border px-3 text-[15px] transition-colors " +
              (recording
                ? "border-danger bg-danger/10 text-danger"
                : "border-border text-muted hover:border-accent hover:text-accent")
            }
          >
            {recording ? "● Listening" : "🎤"}
          </button>
        )}
        <button
          type="submit"
          disabled={busy || text.trim() === ""}
          className="min-h-11 rounded-[10px] bg-accent px-4 text-[15px] font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "…" : "Send"}
        </button>
      </form>
      {speakByDefault && sttAvailable && mode === "speech" && (
        <p className="text-xs text-muted">Hold the microphone to speak; it lands in the box first.</p>
      )}
    </div>
  );
}

function ModeTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "min-h-9 rounded-[10px] px-3 text-sm transition-colors " +
        (active ? "bg-surface-2 text-text" : "text-muted hover:text-text")
      }
    >
      {children}
    </button>
  );
}
