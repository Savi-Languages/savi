import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { LocalDay } from "../lib/localDays";
import { minuteAmount } from "../lib/kindPalette";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import "../coast/calendar.css";

const date = (key: string) => new Date(key + "T12:00:00");
const label = (key: string) =>
  date(key).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const count = (n: number) => n + (n === 1 ? " day" : " days");
const minutes = (ms: number) => minuteAmount(ms / 60000) + " min";

function activities({ byKind: k }: LocalDay) {
  const rows: [string, number][] = [
    ["Listening", k.listenMs + k.relistenMs + k.ambientMs],
    ["Watching", k.watchMs],
    ["Review", k.flashcardMs],
  ];
  if (k.chatMs) rows.push(["Chat", k.chatMs]);
  return rows;
}

const fullDate = (d: LocalDay) =>
  date(d.day).toLocaleDateString(undefined, { dateStyle: "full" });

export default function StreakCalendar({
  days,
  streak,
  lowerBound,
  olderUnavailable,
  cachedStreak,
  checking,
  pendingDays,
  reading,
  queueUnavailable,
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
  pendingDays?: ReadonlySet<string>;
  reading?: ReadonlyMap<string, number>;
  queueUnavailable?: boolean;
  stale?: boolean;
  retry?: () => void;
  close: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [selected, select] = useState("");
  const [listing, list] = useState(false);
  const focusDay = useRef(false);
  const active = useRef<HTMLButtonElement>(null);
  const end = days.length - offset;
  const range = days.slice(Math.max(0, end - 28), end);
  const day = range.find((d) => d.day === selected) ?? range[range.length - 1];
  const today = days.at(-1)?.day;
  const rows = activities(day);
  const pending = (d: LocalDay) => pendingDays?.has(d.day);
  function encounters(d: LocalDay) {
    if (!reading) return "Count unavailable";
    const n = reading.get(d.day) ?? 0;
    return n + (n === 1 ? " word encounter" : " word encounters");
  }
  const unsettled = (d: LocalDay) =>
    checking || stale || queueUnavailable || pending(d);
  function status(d: LocalDay) {
    if (d.totalMs)
      return (
        "Active, " + minutes(d.totalMs) + (pending(d) ? " · Sync pending" : "")
      );
    if (pending(d) || checking) return "Sync pending";
    if (queueUnavailable) return "Sync status unavailable";
    if (reading?.get(d.day)) return "Reading · No measured time";
    return stale ? "History unavailable" : "Rest day";
  }
  function title(d: LocalDay) {
    return (d.day === today ? "Today, " : "") + fullDate(d);
  }
  useLayoutEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    active.current?.focus();
  });
  function visit(index: number) {
    const next = days[index];
    if (!next) return;
    if (!listing && next === day) {
      active.current?.focus();
      return;
    }
    focusDay.current = true;
    list(false);
    setOffset(Math.floor((days.length - 1 - index) / 28) * 28);
    select(next.day);
  }
  function move(event: KeyboardEvent<HTMLButtonElement>, d: LocalDay) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const index = days.indexOf(d);
    const position = new Map([
      ["ArrowLeft", index - 1],
      ["ArrowRight", index + 1],
      ["ArrowUp", index - 7],
      ["ArrowDown", index + 7],
      ["Home", 0],
      ["End", days.length - 1],
    ]).get(event.key);
    if (position === undefined) return;
    event.preventDefault();
    visit(position);
  }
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
        {checking && !stale && !olderUnavailable && (
          <p role="status">Updating history. Showing last synced activity.</p>
        )}
        {(stale || olderUnavailable || queueUnavailable) && (
          <div role="status">
            {stale
              ? "Last synced history."
              : olderUnavailable
                ? "Older history unavailable."
                : null}
            {queueUnavailable && " Could not check unsynced practice."}
            {!stale && cachedStreak && " Last synced streak."}
            <button disabled={checking} onClick={retry}>
              {checking ? "Checking history…" : "Retry history"}
            </button>
          </div>
        )}
        {!!pendingDays?.size && (
          <p role="status">
            Dashed dates have unsynced practice. Totals include only synced
            activity.
          </p>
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
        <button className="calendar-view" onClick={() => list(!listing)}>
          {listing ? "Show calendar" : "Show date list"}
        </button>
        {listing ? (
          <ol
            className="calendar-list"
            role="list"
            aria-label={"Last " + count(days.length)}
          >
            {[...days].reverse().map((d, i) => (
              <li key={d.day}>
                <button
                  aria-pressed={d === day}
                  aria-current={d.day === today ? "date" : undefined}
                  onClick={() => visit(days.length - i - 1)}
                >
                  <b>{title(d)}</b>
                  <span>{status(d)}</span>
                  {d.totalMs > 0 && (
                    <span>
                      {activities(d)
                        .map(([name, ms]) => name + " " + minutes(ms))
                        .join(" · ")}
                    </span>
                  )}
                  {(!!d.totalMs || !!reading?.get(d.day)) && (
                    <span>Reading · {encounters(d)}</span>
                  )}
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <>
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
                  {date(d.day).toLocaleDateString(undefined, {
                    weekday: "short",
                  })}
                </small>
              ))}
              {range.map((d) => (
                <button
                  key={d.day}
                  ref={d === day ? active : undefined}
                  aria-pressed={d === day}
                  aria-current={d.day === today ? "date" : undefined}
                  aria-label={title(d) + ", " + status(d)}
                  onKeyDown={(event) => move(event, d)}
                  data-active={d.totalMs > 0}
                  data-pending={pending(d) || undefined}
                  data-reading={
                    (!d.totalMs && !!reading?.get(d.day)) || undefined
                  }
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
                <strong>
                  {!day.totalMs && unsettled(day) ? "—" : minutes(day.totalMs)}
                </strong>
              </div>
              <p>
                {day.totalMs
                  ? pending(day)
                    ? "Active day · Sync pending"
                    : "Active day"
                  : unsettled(day) || reading?.get(day.day)
                    ? status(day)
                    : "Rest day · No measured activity"}
              </p>
              {(day.totalMs > 0 || !unsettled(day)) && (
                <>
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
                </>
              )}
              {(!!day.totalMs || !!reading?.get(day.day)) && (
                <div className="calendar-row">
                  Reading<b>{encounters(day)}</b>
                </div>
              )}
            </div>
          </>
        )}
        <p>
          Any measured activity counts. The current streak ends today in your
          local time zone. Imported estimates stay separate.
          {reading &&
            " Reading counts recorded Japanese word encounters in " +
              "Reader. They add no time to your streak."}
        </p>
      </div>
    </ReadingDialog>
  );
}
