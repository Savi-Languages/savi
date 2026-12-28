import { readingAccountScope } from "../lib/readingRepository";
import { bookArt } from "./bookArt";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import Recommendations, { preferences, useScores } from "./Recommendations";
import { useState } from "react";
import { useAppLang } from "../lib/appLang";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import { matchesLanguage } from "../lib/languageTag";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { navigate, goBack, type MediaTab } from "../lib/navigation";
import { Glyph } from "../coast/studio/Glyph";
import ChoiceGroup from "../coast/ChoiceGroup";
import MediaPage from "./MediaPage";
import { inProgress, shelfProgress } from "./ReadingPage";
import "./discover.css";

export default function DiscoverPage({
  picks,
  tab,
}: {
  picks?: boolean;
  tab?: MediaTab;
}) {
  const lang = useAppLang();
  const [options, show] = useState(false);
  const [revision, refresh] = useState(0);
  const [formatBefore, remember] = useState("");
  const [format, choose] = useState(() => preferences(lang).format);
  function close() {
    const next = preferences(lang).format;
    if (formatBefore !== next) choose(next);
    show(false);
    refresh((n) => n + 1);
  }
  return (
    <section className="discover-page">
      <button type="button" aria-label="Back" onClick={() => goBack()}>
        <Icon name="back" size={20} />
      </button>
      <div className="discover-heading">
        <h1>Discover</h1>
        <button
          aria-label="Recommendations"
          onClick={() => {
            remember(preferences(lang).format);
            show(true);
          }}
        >
          <Glyph name="Settings" />
        </button>
      </div>
      {options && (
        <ReadingDialog title="Recommendations" onClose={close}>
          <Recommendations
            done={() => {
              close();
              if (!picks) navigate({ page: "media", picks: true });
            }}
          />
        </ReadingDialog>
      )}
      <ChoiceGroup
        kind="navigation"
        label="Discover sections"
        value={picks ? "picks" : "forecasts"}
        options={[
          { label: "For you", value: "picks" },
          { label: "Forecasts", value: "forecasts" },
        ]}
        onChange={(value) =>
          navigate(
            value === "picks"
              ? { page: "media", picks: true }
              : { page: "media" },
            { replace: true },
          )
        }
      />
      {picks ? (
        <Picks
          key={JSON.stringify([readingAccountScope(), lang])}
          revision={revision}
          format={format}
          choose={choose}
        />
      ) : (
        <MediaPage tab={tab ?? "shows"} />
      )}
    </section>
  );
}

// Rank unfinished items locally using reading history.
function Picks({
  revision,
  format,
  choose,
}: {
  revision: number;
  format: string;
  choose: (format: string) => void;
}) {
  const lang = useAppLang();
  const { books, error } = useReadingSummaries();
  const key = JSON.stringify([
    "soak.picks.hidden",
    readingAccountScope(),
    lang,
  ]);
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(ids)) return ids.filter((id) => typeof id === "string");
    } catch {
      /* Session only. */
    }
    return [];
  });
  function hide(ids: string[]) {
    setHidden(ids);
    try {
      localStorage.setItem(key, JSON.stringify(ids));
    } catch {
      /* Session only. */
    }
  }
  const [topic, search] = useState("");
  const [minutes, limit] = useState("");
  const [speed, cap] = useState("");
  const [language, dialect] = useState("");
  const [minimum, requireFamiliar] = useState("");
  const scores = useScores(books, lang, revision);
  if (error) return <p role="alert">Could not load your library.</p>;
  if (!books) return <p role="status">Finding titles…</p>;
  const items = latestEpisodeReadings(books)
    .filter(
      (b) =>
        matchesLanguage(b.lang, lang) &&
        !b.progress.archived &&
        !b.progress.finished &&
        !hidden.includes(b.id) &&
        (!topic.trim() ||
          [b.title, b.author, b.source?.showTitle, b.preview].some((text) =>
            text?.toLowerCase().includes(topic.trim().toLowerCase()),
          )) &&
        (!language || b.lang === language) &&
        (!minutes ||
          (!!b.durationMs && b.durationMs <= Number(minutes) * 60000)) &&
        (!speed || (scores.get(b.id)?.pace ?? Infinity) <= Number(speed)) &&
        (!minimum || (scores.get(b.id)?.familiar ?? -1) >= Number(minimum)) &&
        (format === "all" ||
          Boolean(b.source?.showTitle) === (format === "shows")),
    )
    .sort(
      (a, b) =>
        (scores.get(b.id)?.score ?? 0) - (scores.get(a.id)?.score ?? 0) ||
        Number(inProgress(b)) - Number(inProgress(a)) ||
        (b.progress.lastReadAtMs ?? b.updatedAtMs) -
          (a.progress.lastReadAtMs ?? a.updatedAtMs),
    );
  const [first, ...others] = items;
  function subtitle(book: (typeof items)[number]) {
    const data = scores.get(book.id);
    const details = [
      book.source?.showTitle || book.author,
      data?.familiar !== undefined
        ? data.familiar + "% familiar among " + data.tracked + " assessed"
        : "Familiarity unavailable",
      data?.unassessed ? data.unassessed + " unassessed" : "",
      book.durationMs ? Math.ceil(book.durationMs / 60000) + " min" : "",
      book.lang.includes("-") ? book.lang : "",
      data?.pace ? data.pace + " words/min" : "",
    ];
    if (!data?.pace && data?.familiar === undefined)
      details.push(shelfProgress(book));
    return details.filter(Boolean).join(" · ");
  }
  return (
    <>
      <header>
        <h2>Your picks</h2>
        <select
          aria-label="Format"
          value={format}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="all">All formats</option>
          <option value="shows">Shows</option>
          <option value="books">Books</option>
        </select>
      </header>
      <details className="coast-pick-filters">
        <summary>Filter picks</summary>
        <label>
          Title, topic or author
          <input
            type="search"
            value={topic}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label>
          Language tag
          <select value={language} onChange={(e) => dialect(e.target.value)}>
            <option value="">Any region</option>
            {Array.from(
              new Set(
                books
                  .map((b) => b.lang)
                  .filter((l) => matchesLanguage(l, lang)),
              ),
            ).map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label>
          Maximum duration
          <select value={minutes} onChange={(e) => limit(e.target.value)}>
            <option value="">Any length</option>
            {[5, 15, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} min
              </option>
            ))}
          </select>
        </label>
        <label>
          Maximum pace
          <select value={speed} onChange={(e) => cap(e.target.value)}>
            <option value="">Any pace</option>
            {[100, 150, 200].map((n) => (
              <option key={n} value={n}>
                {n} words/min
              </option>
            ))}
          </select>
        </label>
        <label>
          Minimum familiarity
          <select
            value={minimum}
            onChange={(e) => requireFamiliar(e.target.value)}
          >
            <option value="">Any coverage</option>
            {[50, 75, 90].map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </select>
        </label>
        <p>
          Estimates use up to 20 saved lines near your place. Filters exclude
          titles missing that measurement. Language tags come from the source
          and may not identify the speaker’s accent.
        </p>
        <button
          onClick={() => {
            search("");
            cap("");
            limit("");
            dialect("");
            requireFamiliar("");
            choose("all");
          }}
        >
          Clear filters
        </button>
      </details>
      {first ? (
        <article data-coast-art="">
          <Glyph name={first.source?.showTitle ? "Fruit" : bookArt(first)} />
          <div>
            <p>{subtitle(first)}</p>
            <h2 lang={first.lang}>{first.title}</h2>
            {first.preview && (
              <p className="coast-pick-preview" lang={first.lang}>
                {first.preview}
              </p>
            )}
            <p>
              {inProgress(first)
                ? "Continue where you left off."
                : scores.get(first.id)?.learning
                  ? "Practice words you’re learning."
                  : "From your library"}
            </p>
            <footer>
              <button
                onClick={() => navigate({ page: "reading", bookId: first.id })}
              >
                <Icon name="headphones" size={18} />
                Open {first.source?.showTitle ? "episode" : "book"}
              </button>
              <button onClick={() => hide([...hidden, first.id])}>Hide</button>
            </footer>
          </div>
        </article>
      ) : (
        <p>No more titles in this selection.</p>
      )}
      {hidden.length > 0 && (
        <button onClick={() => hide([])}>Show hidden titles</button>
      )}
      {!first && (
        <button onClick={() => navigate({ page: "relisten" })}>
          Open Library
        </button>
      )}
      {others.length > 0 && <h2>More to explore</h2>}
      {others.slice(0, 12).map((b) => (
        <button
          key={b.id}
          className="pick-row"
          data-coast-art=""
          onClick={() => navigate({ page: "reading", bookId: b.id })}
        >
          <Glyph name={b.source?.showTitle ? "Fruit" : bookArt(b)} />
          <span>
            <span lang={b.lang}>{b.title}</span>
            <small>{subtitle(b)}</small>
          </span>
          <Glyph name="Chevron" />
        </button>
      ))}
    </>
  );
}
