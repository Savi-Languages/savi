import { useState } from "react";
import ReadingDialog from "./ReadingDialog";

export default function ReadingPlaybackTools({
  rate,
  onRate,
  intensive,
  onIntensive,
  remaining,
  onSleep,
  onReplay,
  onBack,
}: {
  rate: number;
  onRate: (rate: number) => void;
  intensive: boolean;
  onIntensive: (on: boolean) => void;
  remaining: string | null;
  onSleep: (minutes: number | null) => void;
  onReplay: (slow?: boolean, previous?: boolean) => void;
  onBack: () => void;
}) {
  const [panel, setPanel] = useState<"replay" | "sleep" | null>(null);
  function choose(action: () => void) {
    setPanel(null);
    action();
  }
  return (
    <>
      <button
        onClick={() => setPanel("replay")}
        aria-haspopup="dialog"
        aria-label="Playback options"
      >
        Playback options{remaining ? " · " + remaining : ""}
      </button>
      {panel === "replay" && (
        <ReadingDialog title="Playback options" onClose={() => setPanel(null)}>
          <label>
            Playback speed
            <select
              value={rate}
              onChange={(e) => onRate(Number(e.target.value))}
            >
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </label>
          <label className="reading-intensive-toggle">
            <input
              type="checkbox"
              aria-label="Sentence mode"
              checked={intensive}
              onChange={(e) => onIntensive(e.target.checked)}
            />
            Pause after each passage
          </label>
          <button onClick={() => setPanel("sleep")}>
            Sleep timer{remaining ? " · " + remaining : ""}
          </button>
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
