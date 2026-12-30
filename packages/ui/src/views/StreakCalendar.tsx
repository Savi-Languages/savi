import { useState } from "react";
import type { LocalDay } from "../lib/localDays";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import "../coast/calendar.css";

const date = (key: string) => new Date(key + "T12:00:00");
const label = (key: string) =>
  date(key).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const count = (n: number) => n + (n === 1 ? " day" : " days");
const minutes = (ms: number) =>
  ms > 0 && ms < 60000 ? "<1 min" : Math.round(ms / 60000) + " min";

export default function StreakCalendar({
  days,
  streak,
  lowerBound,
  olderUnavailable,
  cachedStreak,
  checking,
  stale,
  retry,
  close,
}: {
  days: LocalDay[];
  streak: number;
  lowerBound?: boolean;
  olderUnavailable?: boolean;
  cachedStreak?: boolean;
  checking?: boolean;
  stale?: boolean;
  retry?: () => void;
  close: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [selected, select] = useState("");
  const end = days.length - offset;
  const range = days.slice(Math.max(0, end - 28), end);
  const day = range.find((d) => d.day === selected) ?? range[range.length - 1];
  const today = days.at(-1)?.day;
  const k = day.byKind;
  const rows: [string, number][] = [
    ["Listening", k.listenMs + k.relistenMs + k.ambientMs],
    ["Watching", k.watchMs],
    ["Review", k.flashcardMs],
  ];
  if (k.chatMs) rows.push(["Chat", k.chatMs]);
  let best = 0;
  let run = 0;
  for (const d of days) {
    run = d.totalMs > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  function page(step: number) {
    setOffset(offset + step);
    select("");
  }
  return (
    <ReadingDialog sheet title="Streak calendar" onClose={close}>
      <div className="coast-calendar">
        {(stale || olderUnavailable) && (
          <div role="status">
            {stale ? "Last synced history." : "Older history unavailable."}
            {!stale && cachedStreak && " Last synced streak."}
            <button disabled={checking} onClick={retry}>
              {checking ? "Checking history…" : "Retry history"}
            </button>
          </div>
        )}
        <div className="calendar-summary">
          <span>
            Current streak
            <strong>
              {lowerBound ? "At least " : ""}
              {count(streak)}
            </strong>
          </span>
          <span>
            Best in {count(days.length)}
            <strong>{count(best)}</strong>
          </span>
        </div>
        <div className="calendar-period">
          <button
            aria-label="Earlier dates"
            disabled={end <= 28}
            onClick={() => page(28)}
          >
            <Icon name="back" size={16} />
          </button>
          <strong aria-live="polite">
            {label(range[0].day)} – {label(range[range.length - 1].day)}
          </strong>
          <button
            aria-label="Later dates"
            disabled={!offset}
            onClick={() => page(-28)}
          >
            <Icon name="back" size={16} />
          </button>
        </div>
        <div className="calendar-days">
          {range.slice(0, 7).map((d) => (
            <small key={d.day}>
              {date(d.day).toLocaleDateString(undefined, { weekday: "short" })}
            </small>
          ))}
          {range.map((d) => (
            <button
              key={d.day}
              aria-pressed={d === day}
              aria-current={d.day === today ? "date" : undefined}
              aria-label={
                (d.day === today ? "Today, " : "") +
                label(d.day) +
                ", " +
                (d.totalMs ? "Active, " + minutes(d.totalMs) : "Rest day")
              }
              data-active={d.totalMs > 0}
              onClick={() => select(d.day)}
            >
              <span>{date(d.day).getDate()}</span>
            </button>
          ))}
        </div>
        <div aria-live="polite">
          <div className="calendar-total">
            <strong>
              {day.day === today ? "Today · " : ""}
              {label(day.day)}
            </strong>
            <strong>{minutes(day.totalMs)}</strong>
          </div>
          <p>
            {day.totalMs ? "Active day" : "Rest day · No measured activity"}
          </p>
          <div className="calendar-bar" aria-hidden="true">
            {rows.map(([name, ms]) => (
              <i key={name} style={{ flexGrow: ms }} />
            ))}
          </div>
          <div>
            {rows.map(([name, ms]) => (
              <div key={name} className="calendar-row">
                <i />
                {name}
                <b>{minutes(ms)}</b>
              </div>
            ))}
          </div>
        </div>
        <p>
          Any measured activity counts. The current streak ends today in your
          local time zone. Imported estimates stay separate.
        </p>
      </div>
    </ReadingDialog>
  );
}
