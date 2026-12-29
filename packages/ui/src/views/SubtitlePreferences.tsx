import SubtitlePreferenceToggle from "./SubtitlePreferenceToggle";
import { useState } from "react";
import {
  admissionLimits,
  useSubtitleReviewPreferences,
  type SubtitleReviewToggle,
} from "../lib/useSubtitleReviewPreferences";
import Icon from "./Icon";
import SubtitleDecisions from "./SubtitleDecisions";
import "../coast/subtitles.css";

export default function SubtitlePreferences({
  lang,
  downloadReviews,
}: {
  lang: string;
  downloadReviews?: () => void;
}) {
  const preferences = useSubtitleReviewPreferences();
  const { values, disabled, error, reload, save } = preferences;
  const [panel, setPanel] = useState<"activity" | "">("");
  const toggle = (
    setting: SubtitleReviewToggle,
    title: string,
    description: string,
  ) => (
    <SubtitlePreferenceToggle
      preferences={preferences}
      setting={setting}
      title={title}
      description={description}
    />
  );
  return (
    <div className="subtitle-prefs subtitle-track-settings">
      {error && (
        <p role="alert">
          {error} <button onClick={reload}>Reload</button>
        </p>
      )}
      {toggle(
        "saviSavePausedHovers",
        "Learn from paused hovers",
        "Pause for 1.5 seconds to let AI suggest useful words.",
      )}
      <label className="subtitle-pref">
        <strong>New hover items per day</strong>
        <select
          disabled={disabled}
          value={values.saviDailyAdmissions}
          onChange={(e) =>
            void save("saviDailyAdmissions", Number(e.target.value))
          }
        >
          {admissionLimits.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      {toggle(
        "saviAutoAdmit",
        "Add strong suggestions",
        "Automatically admit the strongest candidates within this limit.",
      )}
      <aside>
        Only new subtitle picks count toward this limit. You can still review
        every due card.
      </aside>
      <h3>Vocabulary evidence</h3>
      {toggle(
        "saviRecordedHistoryComplete",
        "Use complete history",
        "Treat words missing from your vocabulary as new.",
      )}
      <button className="coast-sheet-row" onClick={() => setPanel("activity")}>
        <Icon name="clock" size={20} />
        <span>AI activity and decisions</span>
      </button>
      {downloadReviews && (
        <>
          <h3>Offline access</h3>
          <button className="coast-sheet-row" onClick={downloadReviews}>
            <Icon name="download" size={20} />
            <span>Download saved reviews</span>
          </button>
        </>
      )}
      {panel === "activity" && (
        <SubtitleDecisions
          lang={lang}
          hoverLimit={values.saviDailyAdmissions}
          close={() => setPanel("")}
        />
      )}
    </div>
  );
}
