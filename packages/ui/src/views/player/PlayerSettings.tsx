import { SPEEDS, type usePlayerSpeed } from "./usePlayerSpeed";
import ChoiceGroup from "../../coast/ChoiceGroup";
import SettingsGroup from "../SettingsGroup";
import ReadingDialog from "../ReadingDialog";
import { api } from "../../lib/instances";
import { setCondensedPlayback } from "../../lib/condensedPlayback";
import Icon from "../Icon";
import { TimerButton } from "../SleepTimerControl";
import { useSleepTimer } from "../../lib/useSleepTimer";
interface SettingsProps {
  children: React.ReactNode;
  condensed: boolean;
  speedControl: ReturnType<typeof usePlayerSpeed>;
  timer?: ReturnType<typeof useSleepTimer>;
  repeat?: () => void;
  close(): void;
}

export function PlayerSettings({
  children,
  condensed,
  speedControl,
  timer,
  repeat,
  close,
}: SettingsProps) {
  const { speed, setSpeed } = speedControl;
  return (
    <ReadingDialog
      surface="player"
      title="Player settings"
      sheet
      onClose={() => close()}
    >
      <div className="player-settings-body">
        <section className="player-settings-section" aria-label="Playback mode">
          <h3>Audio</h3>
          <ChoiceGroup
            kind="filter"
            label="Episode audio mode"
            className="playback-mode"
            options={[
              { value: "full", label: "Full episode" },
              { value: "dialogue", label: "Dialogue only" },
            ]}
            value={condensed ? "dialogue" : "full"}
            onChange={(mode) => setCondensedPlayback(api, mode === "dialogue")}
          />
          <p className="playback-mode-hint">
            {condensed
              ? "Skips long stretches without subtitles."
              : "Includes music, ambience, and other non-subtitled " + "audio."}
          </p>
        </section>

        <SettingsGroup title="Speed and repeat" icon="clock">
          <label className="coast-sheet-row">
            Playback speed
            <select
              value={speed}
              onChange={(event) => setSpeed(Number(event.currentTarget.value))}
            >
              {SPEEDS.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
          </label>
          {repeat && (
            <button
              type="button"
              className="coast-sheet-row"
              onClick={() => {
                close();
                repeat();
              }}
            >
              <Icon name="refresh" /> Repeat this line
            </button>
          )}
        </SettingsGroup>
        {timer && <TimerButton timer={timer} row />}
        {children}
      </div>
    </ReadingDialog>
  );
}
