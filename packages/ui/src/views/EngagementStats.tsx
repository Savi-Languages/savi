import ReadingDialog from "./ReadingDialog";
import PersonalStats from "./PersonalStats";
import MetricCard from "./MetricCard";
import { languageLabel } from "./languageLabel";
import StreakCalendar from "./StreakCalendar";
import { TimeStats } from "./studio/TimeStats";
import CoastPage from "./CoastPage";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { useShowLibrary } from "../lib/showLibrary";
import { buildSourceNames } from "../lib/sourceLabel";
import { formatDuration, minuteAmount } from "../lib/kindPalette";
import type { LocalDay, LocalHour } from "../lib/localDays";
import FaultNotice from "./FaultNotice";
import { Panel, Card } from "./stats/sections";
import { ActivityTable, ActivityChart } from "./stats/ActivityChart";
import { DepthMix } from "./stats/DepthMix";
import { TopSources } from "./stats/TopSources";

import { useEngagementReport } from "./stats/useEngagementReport";

const RANGES = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
] as const;

export default function EngagementStats({
  coast = false,
}: { coast?: boolean } = {}) {
  const [selected, select] = useState<number>();
  const [calendar, setCalendar] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [detail, showDetail] = useState(false);
  useEffect(() => {
    if (!detail) return;
    function back(event: Event) {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (advanced) setAdvanced(false);
      else showDetail(false);
    }
    window.addEventListener("savi:native-back", back);
    return () => window.removeEventListener("savi:native-back", back);
  }, [detail, advanced]);
  const lang = useAppLang();
  const [rangeDays, setRangeDays] = useState<number>(coast ? 7 : 1);
  const [showTable, setShowTable] = useState(false);

  // The same account/language library used by Re-listen includes local,
  // synced and saved episodes. Names refresh when that library changes.
  const library = useShowLibrary();
  const names = useMemo(
    () => buildSourceNames(library.episodes),
    [library.episodes],
  );

  const {
    history,
    dayKey,
    todayStart,
    toMs,
    failed,
    retryStreak,
    checking,
    pendingDays,
    queueUnavailable,
    streakLabel,
    report,
    error,
    loading,
    retryReport,
    days,
    hours,
    streakDays,
    streak,
    windowTotal,
    importedByDay,
    importedTotal,
  } = useEngagementReport(lang, rangeDays);
  const week = streakDays.slice(-7).map((d) => ({
    active: d.totalMs > 0,
    label: new Date(d.day + "T12:00:00").toLocaleDateString(undefined, {
      weekday: "short",
    }),
  }));
  const stale = failed === dayKey;
  const cachedStreak =
    !!history &&
    (stale || history.cachedStreak || !!pendingDays?.size || queueUnavailable);
  const closeCalendar = () => setCalendar(false);
  const calendarView =
    calendar &&
    (history ? (
      <StreakCalendar
        key={dayKey}
        days={streakDays}
        reading={history.reading}
        lowerBound={history.lowerBound}
        olderUnavailable={history.olderUnavailable}
        cachedStreak={cachedStreak}
        checking={checking}
        pendingDays={pendingDays}
        queueUnavailable={queueUnavailable}
        stale={stale}
        retry={retryStreak}
        streak={streak}
        close={closeCalendar}
      />
    ) : (
      <ReadingDialog sheet title="Streak calendar" onClose={closeCalendar}>
        {!!pendingDays?.size && (
          <p role="status">Practice on this device is waiting to sync.</p>
        )}
        {queueUnavailable && (
          <p role="status">Could not check unsynced practice.</p>
        )}
        {stale && !checking ? (
          <>
            <p role="alert">Streak history unavailable.</p>
            <button className="coast-sheet-row" onClick={retryStreak}>
              Retry history
            </button>
          </>
        ) : (
          <p role="status">Loading history…</p>
        )}
      </ReadingDialog>
    ));

  const rangePicker = (
    <div className="flex flex-wrap items-center gap-2">
      <div
        className="grid w-full grid-cols-4 gap-1 rounded-card bg-surface p-1"
        role="group"
        aria-label="Time range"
      >
        {RANGES.map((r) => (
          <button
            key={r.days}
            type="button"
            onClick={() => setRangeDays(r.days)}
            aria-pressed={rangeDays === r.days}
            className={
              "min-h-12 rounded-[10px] px-1 text-sm " +
              "transition-colors " +
              (rangeDays === r.days
                ? "bg-accent-dim text-accent"
                : "text-muted hover:bg-surface-2 " + "hover:text-text")
            }
          >
            {r.label}
          </button>
        ))}
      </div>
    </div>
  );
  if (coast && !advanced && !report) {
    return (
      <>
        <CoastPage
          page="stats"
          onCommand={(cmd) => {
            if (cmd === "statsBack") showDetail(false);
            if (cmd === "go:streak") setCalendar(true);
          }}
        >
          <TimeStats
            data={{
              language: languageLabel(lang),
              days: [{ amount: [0, 0, 0, 0], label: "", height: 0 }],
              day: 0,
              streak: streakLabel,
              total: "",
              average: "",
            }}
            activity={detail ? <span /> : null}
            week={week}
            cachedStreak={cachedStreak}
            status={
              error ? (
                <>
                  <p role="alert">Your learning time could not be loaded.</p>
                  <button type="button" onClick={retryReport}>
                    Retry
                  </button>
                </>
              ) : (
                <p role="status">
                  <LoadingLabel>Loading learning time…</LoadingLabel>
                </p>
              )
            }
          />
        </CoastPage>
        {calendarView}
      </>
    );
  }
  if ((loading && !report) || (error && !report)) {
    return (
      <div className="flex flex-col gap-5">
        {rangePicker}
        <Panel>
          {error ? (
            <>
              <FaultNotice fault={error} />
              <button
                className="mt-2 min-h-12 px-4 text-accent"
                onClick={retryReport}
              >
                Retry
              </button>
            </>
          ) : (
            <span role="status">
              <LoadingLabel>Loading learning time…</LoadingLabel>
            </span>
          )}
        </Panel>
      </div>
    );
  }

  if (coast && !advanced && days.length) {
    const peak = Math.max(1, ...days.map((d) => d.totalMs));
    const minutes = (ms: number) => ms / 60000;
    const average = minuteAmount(minutes(windowTotal / days.length));
    function point({ day, totalMs, byKind: k }: LocalDay) {
      return {
        label: new Date(day + "T12:00:00").toLocaleDateString(
          undefined,
          rangeDays > 7
            ? { month: "short", day: "numeric" }
            : { weekday: "short" },
        ),
        amount: [
          minutes(totalMs),
          minutes(k.listenMs + k.relistenMs + k.ambientMs),
          minutes(k.watchMs),
          minutes(k.flashcardMs),
        ],
        height: totalMs ? Math.max(1, Math.round((totalMs / peak) * 100)) : 0,
      };
    }
    const plot = days.map(point);
    const totals = days.reduce(
      (sum, { byKind: k }) => [
        sum[0] + k.listenMs + k.ambientMs + k.relistenMs,
        sum[1] + k.watchMs,
        sum[2] + k.flashcardMs,
        sum[3] + k.chatMs,
      ],
      [0, 0, 0, 0],
    );
    const categories = ["Listening", "Watching", "Review", "Chat"].slice(
      0,
      totals[3] ? 4 : 3,
    );
    const activity = detail ? (
      <section className="activity-summary">
        <div className="flex pair">
          <h2>{rangeDays === 1 ? "Today" : rangeDays + "-day total"}</h2>
          <h3>{windowTotal ? formatDuration(windowTotal) : "0 min"}</h3>
        </div>
        <div className="activity-bar" aria-hidden="true">
          {categories.map((name, i) => (
            <i key={name} style={{ flexGrow: totals[i] }} />
          ))}
        </div>
        <div>
          {categories.map((name, i) => (
            <div key={name} className="activity-row">
              <i />
              {name}
              <strong>
                {totals[i] >= 3600000
                  ? formatDuration(totals[i])
                  : minuteAmount(minutes(totals[i])) + " min"}
              </strong>
            </div>
          ))}
        </div>
        {rangeDays > 1 && (
          <>
            <div className="activity-row">
              Days active
              <strong>
                {days.filter((d) => d.totalMs > 0).length} of {days.length}
              </strong>
            </div>
            <div className="activity-row">
              Daily average
              <strong>{average} min</strong>
            </div>
          </>
        )}
        {importedTotal > 0 && (
          <div className="activity-row">
            Imported estimate<strong>{formatDuration(importedTotal)}</strong>
          </div>
        )}
        <button className="link" data-command="activityMore">
          {rangeDays === 1
            ? "Hourly activity and sources"
            : "Activity breakdown and sources"}
        </button>
      </section>
    ) : null;
    return (
      <div className={detail ? "coast-activity" : "contents"}>
        <CoastPage
          page="stats"
          onPeriod={(n) => {
            select(undefined);
            setRangeDays(n);
          }}
          onCommand={(cmd) => {
            if (cmd.startsWith("day:")) select(Number(cmd.slice(4)));
            if (cmd === "toggle:$statTable") setShowTable((v) => !v);
            if (cmd === "statsBack") showDetail(false);
            if (cmd === "activityMore") setAdvanced(true);
            if (cmd === "go:activity") showDetail(true);
            if (cmd === "go:streak") setCalendar(true);
          }}
        >
          {report?.offline && (
            <p role="status">Showing last synced learning time.</p>
          )}
          <TimeStats
            data={{
              language: languageLabel(lang),
              days: plot,
              day: Math.min(selected ?? plot.length - 1, plot.length - 1),
              streak: streakLabel,
              total: windowTotal ? formatDuration(windowTotal) : "0 min",
              average: average + " min / day",
            }}
            activity={activity}
            personal={<PersonalStats lang={lang} from={todayStart} to={toMs} />}
            week={week}
            cachedStreak={cachedStreak}
            secondary="Watching"
            period={rangeDays}
            table={showTable}
          />
        </CoastPage>
        {calendarView}
      </div>
    );
  }
  const activeDays = days.filter((d) => d.totalMs > 0).length;
  const isToday = rangeDays === 1;
  const activeHours = hours.filter((h) => h.totalMs > 0).length;
  const peakHour = hours.reduce<LocalHour | null>(
    (best, h) =>
      h.totalMs > 0 && (best === null || h.totalMs > best.totalMs) ? h : best,
    null,
  );

  return (
    <div className="flex flex-col gap-5">
      {coast && (
        <button
          aria-label="Back to Activity details"
          className="coast-picker"
          onClick={() => setAdvanced(false)}
        >
          <span aria-hidden="true">‹</span> Activity details
        </button>
      )}
      {rangePicker}

      {/* Today collapses the two multi-day figures — a one-day average is the
          total restated, and "1 / 1 days active" says nothing. Hours active is
          the analogous shape at this resolution. */}
      {(windowTotal > 0 || streak > 0) && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MetricCard
            label={isToday ? "Today" : "Total"}
            value={formatDuration(windowTotal)}
          />
          {isToday ? (
            <MetricCard
              label="Hours active"
              value={activeHours === 0 ? "—" : `${activeHours} / 24`}
            />
          ) : (
            <MetricCard
              label="Daily average"
              value={formatDuration(
                days.length > 0 ? windowTotal / days.length : 0,
              )}
            />
          )}
          {isToday ? (
            <MetricCard
              label="Busiest hour"
              value={
                peakHour === null
                  ? "—"
                  : `${String(peakHour.hour).padStart(2, "0")}:00`
              }
            />
          ) : (
            <MetricCard
              label="Days active"
              value={`${activeDays} / ${days.length}`}
            />
          )}
          <MetricCard label="Streak" value={streakLabel} />
        </div>
      )}
      {windowTotal + importedTotal === 0 ? (
        <Panel>
          {isToday
            ? "No learning time recorded today."
            : "No learning time recorded in this period."}
        </Panel>
      ) : (
        <>
          {/* One bar answers nothing, so Today is charted by HOUR — which also
              answers the question someone actually has about today: when did I
              do it, and is there still room left in the evening. */}
          {importedTotal > 0 && (
            <p
              className={
                "rounded-card border border-border bg-surface p-3 text-sm " +
                "text-muted"
              }
            >
              {formatDuration(importedTotal)} imported runtime estimate. Netflix
              supplies dates, so this time is excluded from hourly activity,
              streaks, and measured engagement.
            </p>
          )}
          {(!isToday || windowTotal > 0) && (
            <Card
              title={
                isToday
                  ? "Engaged time by hour"
                  : "Measured and imported time per day"
              }
              action={
                <button
                  type="button"
                  className={
                    "min-h-12 shrink-0 rounded-lg px-2 text-sm text-accent"
                  }
                  onClick={() => setShowTable((open) => !open)}
                >
                  {showTable ? "Show chart" : "Show table"}
                </button>
              }
            >
              {showTable ? (
                <ActivityTable
                  hours={isToday ? hours : undefined}
                  days={days}
                  importedByDay={importedByDay}
                />
              ) : isToday ? (
                <ActivityChart hours={hours} />
              ) : (
                <ActivityChart days={days} importedByDay={importedByDay} />
              )}
              {!showTable && !isToday && importedTotal > 0 && (
                <p className="text-xs text-muted">
                  Gray bars: imported runtime estimates
                </p>
              )}
            </Card>
          )}
          {windowTotal > 0 && (
            <Card title="How that time was spent">
              <DepthMix days={days} />
            </Card>
          )}
          {report && report.topSources.length > 0 && (
            <Card title="Where the time went">
              <TopSources report={report} names={names} />
            </Card>
          )}
        </>
      )}
    </div>
  );
}
