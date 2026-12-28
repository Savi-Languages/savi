import BookCover from "../BookCover";
import { Glyph } from "../../coast/studio/Glyph";
import type { ScreenData } from "../../coast/studio/model";
export function Home({
  data,
  minutes,
}: {
  minutes?: number;
  data: Pick<ScreenData, "resume" | "next" | "ready" | "language" | "lang">;
}) {
  return (
    <>
      <div className="flex toptools">
        <button
          type="button"
          className="brand"
          data-command="root:home"
          aria-label="Soak home"
        >
          <Glyph name="Logo" />
          soak
        </button>
        <div className="grow"></div>
        <button
          type="button"
          className="ib "
          data-command="go:find"
          aria-label="Search"
          title="Search"
        >
          <Glyph name="Find" />
        </button>
        <button
          type="button"
          className="ib primary"
          data-command="go:add"
          aria-label="Import"
          title="Import"
        >
          <Glyph name="Add" />
        </button>
      </div>
      <div className="scroll" data-scroll="page:home">
        <div className="page moveTarget homePage">
          <header className="pagehead ">
            <div className="titlepair">
              <h1>Home</h1>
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
          <section className="today-summary">
            <div className="subhead">
              <h2>Today</h2>
              <button className="link" data-command="statsView:stats">
                Stats
                <Glyph name="Chevron" />
              </button>
            </div>
            <button className="today-line" data-command="statsView:stats">
              <Glyph name="Speaker" />
              Listening
              <strong>
                {minutes === undefined ? "View time" : minutes + " min"}
              </strong>
            </button>
          </section>
          <section className="today-links">
            <h2>Quick access</h2>
            <button className="more-link" data-command="root:shows">
              <span>
                <Glyph name="Library" />
              </span>
              <strong>Shows</strong>
              <Glyph name="Step" />
            </button>
            <button className="more-link" data-command="shelf:books">
              <span>
                <Glyph name="Read" />
              </span>
              <strong>Books</strong>
              <Glyph name="Step" />
            </button>
            <button className="more-link" data-command="statsView:vocabulary">
              <span>
                <Glyph name="Study" />
              </span>
              <strong>Vocabulary</strong>
              <Glyph name="Step" />
            </button>
          </section>

          <button
            type="button"
            className="continueHero coast-feature"
            data-command="resumeEpisode:0"
            aria-label={[
              data.resume.label,
              data.resume.title,
              data.resume.series,
              data.resume.time,
            ].join(" ")}
          >
            <span className="heroButton">
              <span className="art heroart" data-art="0" aria-hidden="true">
                {data.resume.cover ?? <BookCover {...data.resume} />}
              </span>
              <span
                className="meter "
                role="progressbar"
                aria-label="Episode progress"
                aria-valuenow={data.resume.progress}
              >
                <i style={{ width: data.resume.progress + "%" }}></i>
              </span>
            </span>
            <span className="resumeSummary">
              <span>
                <Glyph name="Read" />
                {data.resume.label}
              </span>
              <small>{data.resume.time}</small>
            </span>
            <span className="continueInfo">
              <span className="continueCopy">
                <strong className="mincho">
                  <span lang={data.lang ?? "ja"} className="">
                    {data.resume.title}
                  </span>
                </strong>
                <span>
                  <span lang={data.lang ?? "ja"} className="">
                    {data.resume.series}
                  </span>
                </span>
              </span>
              <Glyph name="ArrowRight" />
            </span>
          </button>
          <button type="button" className="reviewmini" data-command="go:review">
            <span className="paperPair">
              <Glyph name="Deck" />
            </span>
            <span className="itemtext">
              <strong>{data.ready}</strong>
              <span>Review in context</span>
            </span>
            <Glyph name="Next" />
          </button>
          <section className="nextShelf">
            <div className="subhead ">
              <h2>{data.next.length ? "Up next" : "Library"}</h2>
              <button type="button" className="link " data-command="root:shows">
                {data.next.length ? "Library" : "Browse"}
                <Glyph name="Chevron" />
              </button>
            </div>
            <div className="group borderless">
              {data.next.map((entry, i) => (
                <button
                  key={i}
                  type="button"
                  className="item flat"
                  data-command={"next:" + i}
                >
                  <span className="art thumb" aria-hidden="true">
                    {entry.cover ?? <BookCover {...entry} />}
                  </span>
                  <span className="itemtext">
                    <strong>
                      <span lang={data.lang ?? "ja"}>{entry.title}</span>
                    </strong>
                    <span>
                      <span lang={data.lang ?? "ja"}>{entry.series}</span>
                    </span>
                  </span>
                  <small className="nextDuration">{entry.time}</small>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
