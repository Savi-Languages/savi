import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useSleepTimer } from "../lib/useSleepTimer";
import { hasNativePlayback } from "../lib/playbackElement";
import Icon from "./Icon";

const DURATIONS = [5, 15, 30, 45, 60, 90];

export default function SleepTimerControl({
  audioRef,
}: {
  audioRef: RefObject<HTMLAudioElement | null>;
}) {
  const timer = useSleepTimer(audioRef);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const countdown =
    `${Math.floor(timer.remainingSeconds / 60)}:` +
    `${String(timer.remainingSeconds % 60).padStart(2, "0")}`;
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  return (
    <div
      ref={root}
      className="sleep-timer"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={`speed-btn sleep-timer-trigger${timer.active ? " on" : ""}`}
        aria-label={
          timer.active ? `Sleep timer: ${countdown} remaining` : "Sleep timer"
        }
        aria-expanded={open}
        aria-controls={panelId}
        title="Sleep timer"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="moon" size={18} />
        <span aria-hidden="true">{timer.active ? countdown : "Sleep"}</span>
      </button>
      {open && (
        <div
          id={panelId}
          className="sleep-timer-panel"
          role="group"
          aria-label="Sleep timer options"
        >
          <div className="sleep-timer-heading">
            <strong>Sleep timer</strong>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close sleep timer"
              onClick={close}
            >
              <Icon name="x" size={18} />
            </button>
          </div>
          <p>
            {timer.active
              ? `Pausing in ${countdown}. Choose a new duration to restart.`
              : "Pause playback after…"}
          </p>
          <div className="sleep-timer-presets">
            {DURATIONS.map((minutes) => (
              <button
                type="button"
                className="speed-btn"
                key={minutes}
                onClick={() => {
                  timer.start(minutes);
                  close();
                }}
              >
                {minutes} min
              </button>
            ))}
          </div>
          <p className="sleep-timer-hint">
            {hasNativePlayback()
              ? "Keeps counting while paused and through the next episodes."
              : "Keeps counting while paused. Clears when you leave this " +
                "episode."}
          </p>
          {timer.active && (
            <button
              type="button"
              className="sleep-timer-cancel"
              onClick={() => {
                timer.cancel();
                close();
              }}
            >
              Cancel timer
            </button>
          )}
        </div>
      )}
      <span className="sleep-timer-status" role="status">
        {timer.message}
      </span>
    </div>
  );
}
