import Wordmark from "../../brand/Wordmark";
import { Glyph } from "../../coast/studio/Glyph";
import type { ScreenData } from "../../coast/studio/model";
import { HomeCover } from "./HomeCover";

type HomeData = Pick<
  ScreenData,
  "resume" | "next" | "ready" | "language" | "lang"
>;
type HomeProps = {
  data: HomeData;
  minutes?: number;
  state?: "loading" | "empty" | "error" | "ready";
};

function HomeTools({
  language,
  minutes,
}: {
  language: string;
  minutes?: number;
}) {
  return (
    <header className="home-tools">
      <h1 aria-label="Home">
        <button
          type="button"
          className="brand"
          aria-label="Soak home"
          data-command="root:home"
        >
          <Wordmark />
        </button>
      </h1>
      <button
        type="button"
        className="home-language"
        data-command="go:language"
        title={language}
      >
        <span>{language}</span>
        <Glyph name="Expand" />
      </button>
      <button
        type="button"
        className="home-search"
        data-command="go:find"
        aria-label="Search"
      >
        <Glyph name="Find" />
      </button>
      <button
        type="button"
        className="home-add"
        data-command="go:add"
        aria-label="Import"
      >
        <Glyph name="Add" />
      </button>
      <button
        type="button"
        className="home-today"
        data-command="statsView:stats"
      >
        <Glyph name="Speaker" />
        {minutes === undefined ? "Listening time" : minutes + " min today"}
      </button>
    </header>
  );
}

function Story({ data }: { data: HomeData }) {
  const { resume, lang } = data;
  const { title, series, label, time, progress } = resume;
  return (
    <button
      type="button"
      className="continueHero"
      data-command="resumeEpisode:0"
      aria-label={[label, title, series, time].filter(Boolean).join(" ")}
    >
      <span className="heroart" aria-hidden="true">
        <HomeCover entry={resume} />
      </span>
      <span className="story-copy">
        {series && <span className="story-series">{series}</span>}
        <strong lang={lang}>{title}</strong>
        <span className="story-actions">
          <span className="story-go">
            <Glyph name="Read" />
            {label === "Start reading" ? "Start" : "Continue"}
          </span>
          <span className="story-position">
            <span
              className="story-track"
              role="progressbar"
              aria-label="Reading progress"
              aria-valuenow={progress}
            >
              <i style={{ width: progress + "%" }} />
            </span>
            <small>{time}</small>
          </span>
        </span>
      </span>
    </button>
  );
}

function LibraryIntro({ state, data }: HomeProps) {
  if (state === "loading") {
    return (
      <div
        className="home-opening"
        role="status"
        aria-label={data.resume.title}
      >
        {data.resume.cover}
      </div>
    );
  }
  return (
    <button type="button" className="home-intro" data-command="root:shows">
      <strong>{data.resume.title}</strong>
      <span>
        {data.resume.series}
        <Glyph name="Next" />
      </span>
    </button>
  );
}

function Queue({ data }: { data: HomeData }) {
  return (
    <section className="home-shelf" aria-label="Up next">
      <h2>Up next</h2>
      <div className="home-queue">
        {data.next.map((entry, i) => (
          <button
            key={i}
            type="button"
            data-command={"next:" + i}
            aria-label={[entry.title, entry.series, entry.time]
              .filter(Boolean)
              .join(" ")}
          >
            <span className="home-thumbnail" aria-hidden="true">
              <HomeCover entry={entry} />
            </span>
            <span className="home-caption">
              <strong lang={data.lang}>{entry.title}</strong>
              <small>{entry.series || entry.time}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function Home({ data, minutes, state = "ready" }: HomeProps) {
  return (
    <div className="scroll home-scroll" data-scroll="page:home">
      <div className="home-layout">
        <HomeTools language={data.language} minutes={minutes} />
        <div className="home-current">
          {state === "ready" ? (
            <Story data={data} />
          ) : (
            <LibraryIntro state={state} data={data} />
          )}
          <button
            type="button"
            className="home-review"
            data-command="go:review"
          >
            <span className="home-cards">
              <Glyph name="Deck" />
            </span>
            <strong>Review</strong>
            <span className="home-due">{data.ready}</span>
            <Glyph name="Chevron" />
          </button>
        </div>
        <div className="home-more">
          {data.next.length > 0 && <Queue data={data} />}
          <nav className="home-shortcuts" aria-label="Quick access">
            <button type="button" data-command="root:shows">
              <Glyph name="Library" />
              Shows
            </button>
            <button type="button" data-command="shelf:books">
              <Glyph name="Read" />
              Books
            </button>
            <button type="button" data-command="statsView:vocabulary">
              <Glyph name="Study" />
              Vocabulary
            </button>
          </nav>
        </div>
      </div>
    </div>
  );
}
