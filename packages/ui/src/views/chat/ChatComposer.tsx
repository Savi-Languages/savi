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

import { useEffect, useRef, useState } from "react";
import { fault, toSaviError } from "../../lib/saviError";
import { api } from "../../lib/instances";
import { startRecording, MicError } from "../../lib/chat/mic";
import { createPushToTalk } from "../../lib/chat/pushToTalk";
import { canSpeak, composeAct } from "./chatPresentation";
import { MicIcon, RecordingIcon } from "./icons";
import ReadingDialog from "../ReadingDialog";
import Icon from "../Icon";
import type { LearnerAct } from "../../lib/chat/types";
import type { SaviError } from "../../lib/saviError";
import FaultNotice from "../FaultNotice";

interface Props {
  voiceSheet?: boolean;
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
  voiceSheet,
  lang,
  busy,
  sttAvailable,
  speakByDefault,
  onAct,
  onAskHow,
  onSttUnavailable,
}: Props) {
  const [mode, setMode] = useState<"speech" | "action">("speech");
  /** The field for the mode you are in. */
  const [text, setText] = useState("");
  /** The other kind, added below it. `null` = not offered yet. */
  const [extra, setExtra] = useState<string | null>(null);
  const [voice, openVoice] = useState(false);
  const [recording, setRecording] = useState(false);
  /** Released, and waiting for the words to come back. Without its own
   *  state this looked exactly like nothing happening at all — the button
   *  went back to a microphone, the box sat empty — so learners took the
   *  wait for a failure and spoke again. */
  const [transcribing, setTranscribing] = useState(false);
  const [micError, setMicError] = useState<SaviError | null>(null);
  // The press and the release talk through this rather than through whatever
  // the recorder happens to be doing — see pushToTalk.ts for the race it
  // exists to close.
  const ptt = useRef(createPushToTalk());

  /** A press that ended without a release. Nothing is sent. */
  const cancelMic = () => {
    if (!ptt.current.held()) return;
    ptt.current.cancel();
    setRecording(false);
  };
  // The ways a press can end that are not a release: the window losing focus
  // mid-press, the tab going to the background, the view unmounting. Without
  // these the press stayed "held" until the 60-second cap, and the NEXT
  // release uploaded audio recorded while nobody was holding the button.
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") cancelMic();
    };
    window.addEventListener("blur", cancelMic);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", cancelMic);
      document.removeEventListener("visibilitychange", onHidden);
      ptt.current.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount/unmount
  }, []);

  /** Where the spoken half is typed — the primary field in Say mode, the
   *  added one in Do mode. The microphone follows it, because speech is the
   *  only half worth transcribing. */
  const speechValue = mode === "speech" ? text : (extra ?? "");

  /** Append transcribed words to the field the recording was made FOR.
   *
   *  Functional updates, and the target fixed at release: the transcript
   *  arrives seconds later, and building it from the value as it was at
   *  release overwrote whatever had changed since. */
  const appendSpeech = (target: "text" | "extra", words: string) => {
    const join = (prev: string) => (prev ? `${prev} ${words}` : words);
    if (target === "text") setText(join);
    else setExtra((prev) => join(prev ?? ""));
  };

  const submit = () => {
    if (busy || transcribing) return;
    const act = composeAct(mode, text, extra ?? "");
    if (!act) return;
    onAct(act);
    setText("");
    setExtra(null);
  };

  /** Tab: switch modes while the box is empty, add the other half once it is
   *  not. One key for "the other kind of thing", which is how it reads in use.
   */
  const toggle = () => {
    if (text.trim() === "") {
      setMode(mode === "speech" ? "action" : "speech");
      setExtra(null);
      return;
    }
    setExtra((prev) => (prev === null ? "" : prev));
  };

  const startMic = () => {
    setMicError(null);
    // Synchronous: the button lights on the PRESS, not when the device
    // finishes opening. The gap between those two was the whole bug.
    setRecording(true);
    ptt.current.press(() =>
      startRecording({
        getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
        Recorder: MediaRecorder,
        isTypeSupported: (t) => MediaRecorder.isTypeSupported(t),
      }),
    );
  };

  const stopMic = async () => {
    setRecording(false);
    let out;
    try {
      out = await ptt.current.release();
    } catch (e) {
      setMicError(
        // A MicError already carries a learner-ready sentence; keep it as the
        // detail rather than throwing it away for the generic one.
        toSaviError(e, {
          component: "ui.chatComposer",
          code: "mic_failed",
          detail: e instanceof MicError ? e.message : undefined,
        }),
      );
      return;
    }
    // Nothing outstanding — the second of the mouseup/mouseleave pair that a
    // single press fires. Silence is the only correct response: complaining
    // here put "Didn't catch that" after every SUCCESSFUL recording.
    if (out.kind === "idle") return;
    if (out.kind === "too_short") {
      // Better than sending an empty file and reporting the provider's 400 as
      // "all speech providers failed".
      setMicError(
        fault({
          component: "ui.chatComposer",
          code: "mic_too_short",
          expected: true,
        }),
      );
      return;
    }
    const target = mode === "speech" ? "text" : "extra";
    setTranscribing(true);
    try {
      const res = await api.transcribe(out.blob, lang);
      // Into the box, not straight out. An STT slip the learner cannot fix
      // before sending is worse than typing the sentence themselves.
      appendSpeech(target, res.text);
      openVoice(false);
    } catch (e) {
      // 501 is not a transient failure: this deployment has no speech
      // provider, so hide the microphone rather than let it fail again.
      if ((e as { status?: number })?.status === 501) {
        onSttUnavailable();
        setMicError(
          fault({ component: "ui.chatComposer", code: "mic_unavailable" }),
        );
      } else {
        setMicError(
          toSaviError(e, { component: "ui.chatComposer", code: "stt_failed" }),
        );
      }
    } finally {
      setTranscribing(false);
    }
  };

  const onKeys = (e: React.KeyboardEvent) => {
    if (e.key === "Tab" && !e.shiftKey) {
      // Shift+Tab is left alone, so there is always a way to leave the
      // composer by keyboard.
      e.preventDefault();
      toggle();
      return;
    }
    // Enter sends, shift+enter breaks the line — the convention everywhere
    // else a person types a sentence at somebody.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const labels = {
    speech: { own: "Say", add: "+ say", placeholder: "Say something…" },
    action: {
      own: "Do",
      add: "+ do",
      placeholder: "Describe what you do — hand over your passport…",
    },
  };
  const other = mode === "speech" ? "action" : "speech";
  // Two controls, always. The second one switches modes while the box is
  // empty and ADDS the other half once it is not — which is the moment the
  // learner stops choosing between saying and doing and starts wanting both.
  const adding = text.trim() !== "";
  const otherLabel = adding ? labels[other].add : labels[other].own;

  const micButton = canSpeak("speech", sttAvailable) && (
    <button
      type="button"
      // One recording at a time: a second press while the first is still
      // being transcribed would race it into the box.
      disabled={transcribing}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          if (!e.repeat) startMic();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          void stopMic();
        }
      }}
      onBlur={cancelMic}
      onMouseDown={startMic}
      onMouseUp={() => void stopMic()}
      onMouseLeave={() => void stopMic()}
      onTouchStart={(e) => {
        e.preventDefault();
        startMic();
      }}
      onTouchEnd={(e) => {
        e.preventDefault();
        stopMic();
      }}
      onTouchCancel={cancelMic}
      onPointerCancel={cancelMic}
      aria-label={
        recording
          ? "Release to send"
          : transcribing
            ? "Transcribing"
            : "Hold to speak"
      }
      className={
        "min-h-11 rounded-[10px] border px-3 text-[15px] transition-colors " +
        (recording
          ? "border-danger bg-danger/10 text-danger"
          : transcribing
            ? "border-accent bg-accent-dim text-accent"
            : "border-border text-muted hover:border-accent " +
              "hover:text-accent")
      }
    >
      {recording ? (
        <span className="flex items-center gap-1.5">
          <RecordingIcon size={10} />
          Listening
        </span>
      ) : transcribing ? (
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={
              "h-3 w-3 animate-spin rounded-full border-2 border-accent/30 " +
              "border-t-accent motion-reduce:animate-none"
            }
          />
          {/* The spinner alone on a phone, where the label squeezed the box
              to half its width; the button's name says it either way. */}
          <span className="hidden sm:inline">Transcribing</span>
        </span>
      ) : (
        <MicIcon size={18} />
      )}
    </button>
  );

  /** The field the transcript is about to land in. */
  const awaiting = (field: "text" | "extra") =>
    transcribing && (mode === "speech" ? "text" : "extra") === field;
  /** Border and placeholder colours, SWAPPED rather than stacked: two
   *  `border-*` classes have equal specificity, so appending `border-accent`
   *  after `border-border` did nothing visible — the stylesheet's order
   *  decides, not the class list's. */
  const fieldTone = (field: "text" | "extra") =>
    awaiting(field)
      ? " border-accent placeholder:text-accent cursor-progress"
      : " border-border placeholder:text-muted";

  const openMic =
    voiceSheet && micButton ? (
      <button
        type="button"
        aria-label="Speak your turn"
        className="scene-mic"
        onClick={() => openVoice(true)}
      >
        <MicIcon size={19} />
      </button>
    ) : (
      micButton
    );
  const closeVoice = () => {
    cancelMic();
    openVoice(false);
  };
  return (
    <div className="scene-input flex flex-col gap-2 border-t pt-3">
      {voice && (
        <ReadingDialog
          title="Speak your turn"
          sheet
          onClose={closeVoice}
          footer={
            <button
              className="scene-instead"
              onClick={closeVoice}
              type="button"
            >
              Type instead
            </button>
          }
        >
          <div className="scene-voice">
            <p>
              Hold and release to transcribe your reply. You can edit the text
              before sending.
            </p>
            {micButton}
            <strong>
              {recording
                ? "Release to transcribe"
                : transcribing
                  ? "Transcribing…"
                  : sttAvailable
                    ? "Hold to speak"
                    : "Speech unavailable"}
            </strong>
            {micError && <FaultNotice fault={micError} />}
          </div>
        </ReadingDialog>
      )}
      <div className="flex items-center gap-1 text-sm">
        <ModeTab
          active
          title={`You are ${mode === "speech" ? "speaking" : "acting"}`}
        >
          {labels[mode].own}
        </ModeTab>
        <ModeTab
          active={false}
          onClick={toggle}
          title={
            adding
              ? `Add something to ${other === "speech" ? "say" : "do"} — Tab`
              : "Tab"
          }
        >
          {otherLabel}
        </ModeTab>
        {(mode === "speech" || extra !== null) && (
          <button
            type="button"
            onClick={() => onAskHow(speechValue.trim())}
            disabled={busy}
            className={
              "ml-auto text-xs text-muted transition-colors " +
              "hover:text-accent disabled:opacity-50 " +
              "pointer-coarse:min-h-11 pointer-coarse:px-2"
            }
          >
            How do I say…?
          </button>
        )}
      </div>

      {!voice && micError !== null && <FaultNotice fault={micError} />}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-end gap-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeys}
            rows={2}
            placeholder={labels[mode].placeholder}
            disabled={busy}
            // Read-only, not disabled: it stays legible and focusable, but
            // nothing typed now can be overwritten by the words arriving.
            readOnly={awaiting("text")}
            aria-busy={awaiting("text")}
            className={
              "min-h-11 flex-1 resize-none rounded-md border " +
              "bg-surface px-3 py-2 text-base text-text " +
              "disabled:opacity-50 " +
              // An action reads in italics in the transcript; it should look
              // the same while it is being written.
              (mode === "action" ? "italic" : "") +
              fieldTone("text")
            }
          />
          {mode === "speech" && openMic}
        </div>

        {/* The added half sits BELOW what was already typed, in the order the
            beat reads. */}
        {extra !== null && (
          <div className="flex items-end gap-2">
            <input
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={onKeys}
              autoFocus
              placeholder={
                other === "speech"
                  ? "…and you say…"
                  : "…while you — wave, hand over the ticket…"
              }
              disabled={busy}
              readOnly={awaiting("extra")}
              aria-busy={awaiting("extra")}
              className={
                "min-h-11 flex-1 rounded-md border bg-surface " +
                "px-3 py-2 text-base text-text " +
                "disabled:opacity-50 " +
                (other === "action" ? "italic" : "") +
                fieldTone("extra")
              }
            />
            {other === "speech" && openMic}
            <button
              type="button"
              onClick={() => setExtra(null)}
              aria-label="Drop it"
              className={
                "min-h-11 rounded-[10px] px-2 text-sm text-muted " +
                "transition-colors hover:text-danger"
              }
            >
              <Icon name="x" size={16} />
            </button>
          </div>
        )}

        <button
          type="submit"
          aria-label="Send"
          disabled={busy || transcribing || text.trim() === ""}
          className={
            "min-h-11 self-end rounded-[10px] bg-accent px-4 text-[15px] " +
            "font-medium text-accent-ink transition-opacity hover:opacity-90 " +
            "disabled:opacity-50"
          }
        >
          {busy ? "…" : <span aria-hidden="true">↑</span>}
        </button>
      </form>
      {!voiceSheet && speakByDefault && sttAvailable && mode === "speech" && (
        <p className="text-xs text-muted">
          Hold the microphone to speak; it lands in the box first.
        </p>
      )}
    </div>
  );
}

function ModeTab({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick?(): void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={
        "min-h-9 rounded-[10px] px-3 text-sm transition-colors " +
        "pointer-coarse:min-h-11 " +
        (active ? "bg-surface-2 text-text" : "text-muted hover:text-text")
      }
    >
      {children}
    </button>
  );
}
