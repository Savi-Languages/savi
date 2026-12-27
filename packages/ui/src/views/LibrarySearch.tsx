import BookCover from "./BookCover";
import LoadMore from "../coast/LoadMore";
import { useState } from "react";
import { useAppLang } from "../lib/appLang";
import { librarySearchKey } from "../lib/librarySearch";
import { matchesLanguage } from "../lib/languageTag";
import { navigate } from "../lib/navigation";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import type { WatchReviewItem } from "../lib/watchReview";
import ChoiceGroup from "../coast/ChoiceGroup";
import { Glyph } from "../coast/studio/Glyph";
import { useSavedItems, SavedDetail } from "./SavedPassages";
import "../coast/search.css";

const sections = ["All", "Books", "Shows", "Words", "Lines"] as const;
export default function LibrarySearch({ close }: { close: () => void }) {
  const lang = useAppLang();
  return <SearchResults key={lang} lang={lang} close={close} />;
}
function SearchResults({ lang, close }: { lang: string; close: () => void }) {
  const [query, setQuery] = useState("");
  const [filter, choose] = useState<(typeof sections)[number]>("All");
  const [selected, select] = useState<WatchReviewItem>();
  const [limit, setLimit] = useState(12);
  const { books, error } = useReadingSummaries();
  const { items, failed, retry, setRetry } = useSavedItems(lang);
  const needle = librarySearchKey(query);
  const has = (...fields: (string | undefined)[]) =>
    librarySearchKey(fields.join(" ")).includes(needle);
  const all = filter === "All";
  const titles = (books ?? [])
    .filter(
      (b) =>
        matchesLanguage(b.lang, lang) &&
        !b.progress.archived &&
        (all || filter === (b.source?.showTitle ? "Shows" : "Books")) &&
        has(b.title, b.author, b.source?.showTitle),
    )
    .sort(
      (a, b) =>
        (b.progress.lastReadAtMs ?? b.updatedAtMs) -
        (a.progress.lastReadAtMs ?? a.updatedAtMs),
    );
  const words =
    all || filter === "Words"
      ? (items?.filter((i) => i.focus.trim() && has(i.focus, i.meaning)) ?? [])
      : [];
  const lines =
    filter === "Lines" || (needle && all)
      ? (items?.filter(
          (i) => i.lineText && has(i.lineText, i.show, i.episodeTitle),
        ) ?? [])
      : [];
  function entries(label: string, rows: WatchReviewItem[], word: boolean) {
    if (!rows.length) return null;
    return (
      <section>
        <header>
          <h2>{label}</h2>
          {word && (
            <button
              onClick={() => {
                close();
                navigate({ page: "stats", tab: "saved" });
              }}
            >
              All saved words
            </button>
          )}
        </header>
        {rows.slice(0, limit).map((item) => (
          <button
            className="coast-search-row"
            key={item.id}
            onClick={() => select(item)}
          >
            <span lang={lang}>
              {word ? item.focus : item.lineText}
              <small>{word ? item.meaning : item.episodeTitle}</small>
            </span>
            <Glyph name="Bookmark" />
            <Glyph name="Step" />
          </button>
        ))}
      </section>
    );
  }
  return (
    <div className="coast-search-page" data-coast-art="">
      <label>
        <Glyph name="Find" />
        <input
          type="search"
          autoFocus
          aria-label="Search titles, people, words or lines"
          value={query}
          placeholder="Titles, people, words or lines"
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(12);
          }}
        />
      </label>
      <ChoiceGroup
        kind="filter"
        label="Search in"
        value={filter}
        options={sections.map((value) => ({ value, label: value }))}
        onChange={(value) => {
          choose(value);
          setLimit(12);
        }}
      />
      {titles.length > 0 && (
        <>
          <h2>{needle ? "Titles" : "Recently opened"}</h2>
          {titles.slice(0, limit).map((b) => (
            <button
              className="coast-search-row"
              key={b.id}
              onClick={() => {
                close();
                navigate({ page: "reading", bookId: b.id });
              }}
            >
              <span className="coast-search-cover">
                <BookCover {...b} />
              </span>
              <span lang={b.lang}>
                {b.title}
                <small>{b.source?.showTitle || b.author}</small>
              </span>
              <Glyph name="Step" />
            </button>
          ))}
        </>
      )}
      {error && <p role="alert">Library search unavailable.</p>}
      {entries("Saved words", words, true)}
      {entries("Saved lines", lines, false)}
      {failed && (
        <p role="alert">
          Saved items unavailable.{" "}
          <button onClick={() => setRetry(retry + 1)}>Retry</button>
        </p>
      )}
      {!error &&
        !failed &&
        titles.length + words.length + lines.length === 0 && (
          <p role="status">{!items || !books ? "Searching…" : "No matches."}</p>
        )}
      {Math.max(titles.length, words.length, lines.length) > limit && (
        <LoadMore count={limit} load={() => setLimit(limit + 25)} />
      )}
      {selected && (
        <SavedDetail
          lang={lang}
          items={items}
          selected={selected}
          onClose={() => select(undefined)}
        />
      )}
    </div>
  );
}
