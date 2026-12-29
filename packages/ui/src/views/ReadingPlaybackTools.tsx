import PreferenceSwitch from "./PreferenceSwitch";
import ChoiceGroup from "../coast/ChoiceGroup";
import { ToolRow } from "./ToolRow";
import Icon from "./Icon";

import ReadingDialog from "./ReadingDialog";

export default function ReadingPlaybackTools({
  rate,
  onRate,
  intensive,
  onIntensive,
  repeating,
  onRepeat,
  next,
  onNext,
  remaining,
  onSleep,
  onReplay,
  onBack,
  panel,
  setPanel,
}: {
  rate: number;
  onRate: (rate: number) => void;
  intensive: boolean;
  repeating: 1 | 2 | 5 | "infinite";
  onRepeat: (on: 1 | 2 | 5 | "infinite") => void;
  next?: boolean;
  onNext: (on: boolean) => void;
  onIntensive: (on: boolean) => void;
  remaining: string | null;
  onSleep: (minutes: number | null) => void;
  onReplay: (slow?: boolean, previous?: boolean) => void;
  onBack: () => void;
  panel: "replay" | "sleep" | null;
  setPanel: (panel: "replay" | "sleep" | null) => void;
}) {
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
        title="Playback options"
        className="reader-playback-menu"
      >
        <strong>{rate}×</strong>
        {remaining && <small>{remaining}</small>}
      </button>
      {panel === "replay" && (
        <ReadingDialog
          title="Playback options"
          heading="Playback"
          onClose={() => setPanel(null)}
        >
          <div className="coast-tools">
            <h3>Playback speed</h3>
            <ChoiceGroup
              kind="filter"
              label="Playback speed"
              className="coast-speed"
              value={String(rate)}
              options={[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => ({
                value: String(n),
                label: n + "×",
              }))}
              onChange={(v) => onRate(Number(v))}
            />
            <PreferenceSwitch
              className="coast-after"
              checked={intensive}
              onChange={onIntensive}
              role="checkbox"
            >
              <span>Pause after each passage</span>
            </PreferenceSwitch>

            <h3>Plays per passage</h3>
            <ChoiceGroup
              kind="filter"
              label="Plays per passage"
              value={String(repeating) as "1" | "2" | "5" | "infinite"}
              options={[
                { value: "1", label: "Once" },
                { value: "2", label: "2×" },
                { value: "5", label: "5×" },
                { value: "infinite", label: "∞" },
              ]}
              onChange={(v) =>
                onRepeat(
                  v === "infinite" ? v : v === "2" ? 2 : v === "5" ? 5 : 1,
                )
              }
            />
            <small>
              {repeating === "infinite"
                ? "Loop this passage until you switch back."
                : repeating === 1
                  ? "Play each passage once."
                  : "Play each passage " + repeating + " times, then move on."}
            </small>
            {next !== undefined && (
              <PreferenceSwitch
                className="coast-after"
                checked={next}
                onChange={onNext}
                label="Play next episode"
                role="checkbox"
              >
                <span>
                  Play next episode
                  <small>Stay in the same language and series.</small>
                </span>
              </PreferenceSwitch>
            )}
            <ToolRow
              title="Sleep timer"
              detail={remaining ?? "Off"}
              icon="moon"
              select={() => setPanel("sleep")}
            />
            <h3>Replay</h3>
            <ToolRow
              title="This sentence"
              label="Replay sentence"
              icon="refresh"
              select={() => choose(() => onReplay())}
            />
            <ToolRow
              title="Previous sentence"
              label="Replay previous sentence"
              icon="skip-back"
              select={() => choose(() => onReplay(false, true))}
            />
            <ToolRow
              title="This sentence at half speed"
              label="Replay sentence at half speed"
              icon="clock"
              select={() => choose(() => onReplay(true))}
            />
            <ToolRow
              title="Back 10 seconds"
              icon="refresh"
              select={() => choose(onBack)}
            />
          </div>
        </ReadingDialog>
      )}
      {panel === "sleep" && (
        <ReadingDialog title="Sleep timer" onClose={() => setPanel(null)}>
          <p className="coast-timer-lead">
            {remaining
              ? `Audio stops in ${remaining}. Choose a new duration to ` +
                `restart the timer.`
              : "Pause playback after"}
          </p>
          <div className="coast-tools">
            {[5, 10, 15, 30, 45, 60].map((minutes) => (
              <button
                className="coast-minute"
                key={minutes}
                onClick={() => choose(() => onSleep(minutes))}
              >
                {minutes === 60 ? "1 hour" : `${minutes} minutes`}{" "}
                <Icon name="clock" size={18} />
              </button>
            ))}
          </div>
          <p className="coast-timer-note">
            The countdown continues while paused and clears when you leave the
            book or episode. A new timer replaces it.
          </p>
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
