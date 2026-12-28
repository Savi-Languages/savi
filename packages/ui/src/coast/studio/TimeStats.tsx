import { Glyph } from "./Glyph";
import type { ScreenData } from "./model";
export function TimeStats({
  data,
  status,
  active = "time",
  week,
  period = 7,
  table = false,
  activity,
  personal,
  secondary = "Reading",
}: {
  active?: "time" | "words" | "saved";
  status?: import("react").ReactNode;
  week?: ScreenData["days"];
  period?: number;
  table?: boolean;
  personal?: import("react").ReactNode;
  activity?: import("react").ReactNode;
  secondary?: string;
  data: Pick<
    ScreenData,
    "day" | "days" | "streak" | "total" | "average" | "language"
  >;
}) {
  const day = data.days[data.day];
  return (
    <>
      <div
        key={activity ? "detail" : "stats"}
        className="scroll"
        data-scroll="page:stats"
      >
        <div className="page moveTarget statsPage">
          {activity ? (
            <header className="activity-heading">
              <button
                className="ib"
                aria-label="Back to Stats"
                data-command="statsBack"
              >
                <Glyph name="ArrowRight" />
              </button>
              <h1>Activity details</h1>
            </header>
          ) : (
            <>
              <header className="pagehead ">
                <div className="titlepair">
                  <h1>Stats</h1>
                  <button
                    type="button"
                    className="btn soft sm pill"
                    data-command="go:language"
                  >
                    <Glyph name="Language" />
                    <span>{data.language}</span>
                  </button>
                </div>
              </header>
              <div
                className="choice statsTabs"
                role="navigation"
                aria-label="Stats sections"
              >
                <button
                  type="button"
                  className={active === "time" ? "sel" : undefined}
                  data-command="statsView:stats"
                  aria-current={active === "time"}
                >
                  Time
                </button>
                <button
                  type="button"
                  data-command="statsView:vocabulary"
                  className={active === "words" ? "sel" : undefined}
                  aria-current={active === "words"}
                >
                  Vocabulary
                </button>
                <button
                  type="button"
                  data-command="statsView:saved"
                  className={active === "saved" ? "sel" : undefined}
                  aria-current={active === "saved"}
                >
                  Saved
                </button>
              </div>
            </>
          )}
          {status ?? (
            <>
              {!activity && (
                <button
                  type="button"
                  className="streakCard"
                  data-command="go:streak"
                  aria-label={data.streak + " View streak calendar"}
                >
                  <div className="streakBanner">
                    <span
                      className="art streakScene"
                      data-art="0"
                      aria-hidden="true"
                    >
                      <Glyph name="StreakArt" />
                    </span>
                    <span className="streakHeadline">
                      <div className="flex ">
                        <Glyph name="Flame" />
                        Current streak
                      </div>
                      <strong>{data.streak}</strong>
                    </span>
                    <span className="streakArrow">
                      <Glyph name="Step" />
                    </span>
                  </div>
                  <div className="weekDays">
                    {(week ?? data.days).map((d, i) => (
                      <span
                        key={i}
                        className={
                          "weekDay " +
                          (i === (week ?? data.days).length - 1 ? "now " : "") +
                          (d.amount[0] ? "studied" : "")
                        }
                      >
                        <small>{d.label}</small>
                        <i>{!!d.amount[0] && <Glyph name="Check" />}</i>
                      </span>
                    ))}
                  </div>
                </button>
              )}
              <section className="timeGraph">
                <div className="flex pair ">
                  {activity ? (
                    <h3>Learning time</h3>
                  ) : (
                    <div className="eyebrow ">Learning time</div>
                  )}
                  <label className="quietPicker periodSelect">
                    <span>{period === 1 ? "Today" : period + " days"}</span>
                    <Glyph name="Expand" />
                    <select
                      defaultValue={period}
                      data-key="$days"
                      aria-label="Time range"
                    >
                      <option value="1">Today</option>
                      <option value="7">7 days</option>
                      <option value="30">30 days</option>
                      <option value="90">90 days</option>
                    </select>
                  </label>
                </div>
                {activity ? (
                  <div className="flex pair activity-by-day">
                    <h2>By day</h2>
                    <button
                      type="button"
                      className="link"
                      data-command="toggle:$statTable"
                    >
                      {table ? "Chart" : "Table"}
                      <Glyph name="Table" />
                    </button>
                  </div>
                ) : (
                  <div className="timeFigure">
                    <strong>{data.total}</strong>
                    <span>{data.average}</span>
                  </div>
                )}
                <section className="plotArea">
                  <div className="flex pair ">
                    <h3 className="plotWhen">
                      {data.day === data.days.length - 1 ? "Today" : day.label}
                    </h3>
                    <span className="badge blue plotReading">
                      {day.amount[0]} min
                    </span>
                  </div>
                  {table ? (
                    <table className="dayList">
                      <thead>
                        <tr>
                          <th>Day</th>
                          <th>Minutes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.days.map((d, i) => (
                          <tr key={i}>
                            <td>{d.label}</td>
                            <td>{d.amount[0]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div
                      className={data.days.length > 7 ? "bars dense" : "bars"}
                    >
                      {data.days.map((d, i) => (
                        <button
                          key={i}
                          className={i === data.day ? "here" : ""}
                          aria-label={d.label + " " + d.amount[0] + " minutes"}
                          aria-pressed={i === data.day}
                          data-command={"day:" + i}
                        >
                          <span className="plotstick">
                            <i className="est" />
                            <i
                              className={d.height ? undefined : "zero"}
                              style={{ height: d.height + "%" }}
                            />
                          </span>
                          <small>{d.label}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="timeSlice">
                    <div>
                      <span>Listening</span>
                      <strong>{day.amount[1]} min</strong>
                    </div>
                    <div>
                      <span>{secondary}</span>
                      <strong>{day.amount[2]} min</strong>
                    </div>
                    <div>
                      <span>Review</span>
                      <strong>{day.amount[3]} min</strong>
                    </div>
                  </div>
                </section>
                {activity ?? (
                  <div className="flex pair graphLinks">
                    <button
                      type="button"
                      className="link "
                      data-command="toggle:$statTable"
                    >
                      {table ? "Show chart" : "Show table"}
                      <Glyph name="Table" />
                    </button>
                    <button
                      type="button"
                      className="link "
                      data-command="go:activity"
                    >
                      Activity details
                      <Glyph name="Chevron" />
                    </button>
                  </div>
                )}
              </section>
              {!activity && personal}
            </>
          )}
        </div>
      </div>
    </>
  );
}
