import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import { useSleepTimer } from "../lib/useSleepTimer";
import { hasNativePlayback } from "../lib/playbackElement";
import Icon from "./Icon";

const DURATIONS = [5, 15, 30, 45, 60, 90];

export type SleepTimerPlayback = Pick<
  ReturnType<typeof useSleepTimer>,
  "beforePlay" | "expireIfDue"
>;

export default function SleepTimerControl({
  audioRef,
  playback,
  playButton,
  onExpire,
}: {
  playButton?: RefObject<HTMLButtonElement | null>;
  playback?: RefObject<SleepTimerPlayback | null>;
  onExpire?: () => void;
  audioRef: RefObject<HTMLAudioElement | null>;
}) {
  const timer = useSleepTimer(audioRef, onExpire);
  const { beforePlay, expireIfDue } = timer;
  useImperativeHandle(playback, () => ({ beforePlay, expireIfDue }), [
    beforePlay,
    expireIfDue,
  ]);
  return <TimerButton timer={timer} playButton={playButton} />;
}

export function TimerButton({
  timer,
  row = false,
  playButton,
}: {
  timer: ReturnType<typeof useSleepTimer>;
  row?: boolean;
  playButton?: RefObject<HTMLButtonElement | null>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  // Expiry and episode end can both remove the focused Cancel button.
  const watchCancel = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button)
        trigger.current?.focus({ preventScroll: true });
    };
  }, []);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const countdown =
    `${Math.floor(timer.remainingSeconds / 60)}:` +
    `${String(timer.remainingSeconds % 60).padStart(2, "0")}`;
  const close = (event?: MouseEvent<HTMLButtonElement>) => {
    setOpen(false);
    // Keyboard and assistive activation have click detail 0. Preserve
    // native Space there, but restore player shortcuts after a pointer tap.
    const target = event?.detail ? playButton?.current : null;
    (target ?? trigger.current)?.focus({ preventScroll: true });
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
        className={
          row
            ? "coast-sheet-row"
            : `speed-btn sleep-timer-trigger${timer.active ? " on" : ""}`
        }
        aria-label={
          timer.active ? `Sleep timer: ${countdown} remaining` : "Sleep timer"
        }
        aria-expanded={open}
        aria-controls={panelId}
        title="Sleep timer"
        onClick={(event) => (open ? close(event) : setOpen(true))}
      >
        <Icon name="moon" size={18} />
        {row ? (
          <span>
            Sleep timer<small>{timer.active ? countdown : "Off"}</small>
          </span>
        ) : (
          <span aria-hidden="true">{timer.active ? countdown : "Sleep"}</span>
        )}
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
                onClick={(event) => {
                  timer.start(minutes);
                  close(event);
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
              ref={watchCancel}
              className="sleep-timer-cancel"
              onClick={(event) => {
                timer.cancel();
                close(event);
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
