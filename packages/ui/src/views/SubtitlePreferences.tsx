import { useEffect, useState } from "react";
import { api } from "../lib/instances";
import { optionalAccountSubject } from "../lib/accountSubject";
import Icon from "./Icon";
import SubtitleDecisions from "./SubtitleDecisions";
import "../coast/subtitles.css";

const defaults = {
  saviDailyAdmissions: 3,
  saviSavePausedHovers: false,
  saviAutoAdmit: false,
  saviRecordedHistoryComplete: false,
  saviEpisodeDiscoveries: false,
};
type Key = keyof typeof defaults;

export default function SubtitlePreferences({
  lang,
  downloadReviews,
}: {
  lang: string;
  downloadReviews?: () => void;
}) {
  const [values, setValues] = useState(defaults);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, message] = useState("");
  const [retry, refresh] = useState(0);
  const [panel, setPanel] = useState<"activity" | "">("");
  const [owner] = useState(() => optionalAccountSubject(api.token));
  useEffect(() => {
    let active = true;
    setReady(false);
    message("");
    api
      .getSettings("subtitleReview", { fresh: true })
      .then(({ settings }) => {
        if (!active || owner !== optionalAccountSubject(api.token)) return;
        const count = Number(settings.saviDailyAdmissions?.value ?? 3);
        setValues({
          saviDailyAdmissions: [0, 1, 3, 5, 10, 20].includes(count) ? count : 3,
          saviSavePausedHovers: settings.saviSavePausedHovers?.value === true,
          saviAutoAdmit: settings.saviAutoAdmit?.value === true,
          saviRecordedHistoryComplete:
            settings.saviRecordedHistoryComplete?.value === true,
          saviEpisodeDiscoveries:
            settings.saviEpisodeDiscoveries?.value === true,
        });
        setReady(true);
      })
      .catch(() => {
        if (active) message("Couldn’t load subtitle settings.");
      });
    return () => {
      active = false;
    };
  }, [retry, owner]);
  async function save(key: Key, value: boolean | number) {
    if (!ready || saving || owner !== optionalAccountSubject(api.token)) return;
    setSaving(true);
    message("");
    try {
      const row = await api.putSetting(key, value, Date.now());
      if (typeof row.value !== typeof value) throw Error();
      setValues((old) => ({ ...old, [key]: row.value }));
    } catch {
      message("Change not saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }
  const toggle = (
    key: Exclude<Key, "saviDailyAdmissions">,
    title: string,
    description: string,
  ) => (
    <label className="subtitle-pref">
      <span>
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={title}
        checked={values[key]}
        disabled={!ready || saving}
        onChange={(event) => void save(key, event.target.checked)}
      />
    </label>
  );
  return (
    <div className="subtitle-prefs subtitle-track-settings">
      {error && (
        <p role="alert">
          {error} <button onClick={() => refresh(retry + 1)}>Reload</button>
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
          disabled={!ready || saving}
          value={values.saviDailyAdmissions}
          onChange={(e) =>
            void save("saviDailyAdmissions", Number(e.target.value))
          }
        >
          {[0, 1, 3, 5, 10, 20].map((n) => (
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
