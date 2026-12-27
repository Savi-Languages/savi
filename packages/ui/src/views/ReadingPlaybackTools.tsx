import { useState } from "react";
import ReadingDialog from "./ReadingDialog";

export default function ReadingPlaybackTools({
  remaining,
  pauseAfterSentence,
  onSleep,
  onReplay,
  onBack,
  onPauseAfterSentence,
}: {
  remaining: string | null;
  pauseAfterSentence: boolean;
  onSleep: (minutes: number | null) => void;
  onReplay: (slow?: boolean, previous?: boolean) => void;
  onBack: () => void;
  onPauseAfterSentence: (enabled: boolean) => void;
}) {
  const [panel, setPanel] = useState<"replay" | "sleep" | null>(null);
  function choose(action: () => void) {
    setPanel(null);
    action();
  }
  return (
    <>
      <button
        aria-label="Replay options"
        aria-haspopup="dialog"
        onClick={(event) => {
          event.currentTarget.focus();
          setPanel("replay");
        }}
      >
        Replay options
      </button>
      <button
        className={remaining ? "reading-timer-active" : ""}
        aria-label={
          remaining ? `Sleep timer, ${remaining} remaining` : "Sleep timer"
        }
        aria-haspopup="dialog"
        onClick={(event) => {
          event.currentTarget.focus();
          setPanel("sleep");
        }}
      >
        {remaining ? `◷ ${remaining}` : "◷ Sleep"}
      </button>
      {panel === "replay" && (
        <ReadingDialog title="Replay options" onClose={() => setPanel(null)}>
          <div className="reading-playback-options">
            <button onClick={() => choose(() => onReplay())}>
              Replay sentence
            </button>
            <button onClick={() => choose(() => onReplay(false, true))}>
              Replay previous sentence
            </button>
            <button onClick={() => choose(onBack)}>Back 10 seconds</button>
            <button onClick={() => choose(() => onReplay(true))}>
              Replay sentence at half speed
            </button>
          </div>
          <label className="reading-playback-setting">
            <span>
              <strong>Pause after each sentence</strong>
              <small>
                Wait for Continue before moving to the next sentence.
              </small>
            </span>
            <input
              aria-label="Pause after each sentence"
              role="switch"
              type="checkbox"
              checked={pauseAfterSentence}
              onChange={(event) => onPauseAfterSentence(event.target.checked)}
            />
          </label>
          <p className="reading-small">
            Replay starts the original audio. Half-speed replay returns to your
            chosen speed when the sentence ends.
          </p>
        </ReadingDialog>
      )}
      {panel === "sleep" && (
        <ReadingDialog title="Sleep timer" onClose={() => setPanel(null)}>
          <p className="reading-small">
            {remaining
              ? `Audio stops in ${remaining}. Choose a new duration to ` +
                `restart the timer.`
              : "Stop audio automatically after:"}
          </p>
          <div className="reading-playback-options">
            {[5, 10, 15, 30, 45, 60].map((minutes) => (
              <button
                key={minutes}
                onClick={() => choose(() => onSleep(minutes))}
              >
                {minutes === 60 ? "1 hour" : `${minutes} minutes`}
              </button>
            ))}
          </div>
          {remaining && (
            <button
              className="reading-timer-cancel"
              onClick={() => choose(() => onSleep(null))}
            >
              Cancel sleep timer
            </button>
          )}
        </ReadingDialog>
      )}
    </>
  );
}
