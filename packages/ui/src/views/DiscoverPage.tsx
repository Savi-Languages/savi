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
        <Picks key={lang} revision={revision} format={format} choose={choose} />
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
  const [hidden, hide] = useState<string[]>([]);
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
      data?.familiar !== undefined ? data.familiar + "% familiar" : "",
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
