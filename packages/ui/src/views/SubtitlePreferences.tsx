import SubtitlePreferenceToggle from "./SubtitlePreferenceToggle";
import { useState } from "react";
import {
  admissionLimits,
  useSubtitleReviewPreferences,
  type SubtitleReviewToggle,
} from "../lib/useSubtitleReviewPreferences";
import { SheetAction } from "./SheetAction";
import SubtitleDecisions from "./SubtitleDecisions";
import SubtitleKnown from "./SubtitleKnown";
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
  const [panel, setPanel] = useState<"activity" | "known" | "">("");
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
      <SheetAction icon="clock" onClick={() => setPanel("activity")}>
        AI activity and decisions
      </SheetAction>
      <SheetAction icon="check" onClick={() => setPanel("known")}>
        Words marked known
      </SheetAction>
      {downloadReviews && (
        <>
          <h3>Offline access</h3>
          <SheetAction icon="download" onClick={downloadReviews}>
            Download saved reviews
          </SheetAction>
        </>
      )}
      {panel === "known" && (
        <SubtitleKnown lang={lang} close={() => setPanel("")} />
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
