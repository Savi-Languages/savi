import BookCover from "./BookCover";
import LoadMore from "./LoadMore";
import { useLibraryPassages } from "../lib/useLibraryPassages";
import { passageDestination } from "../lib/libraryPassages";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import { useSearchList } from "../lib/useSearchReturn";
import { formatDuration } from "../lib/format";
import { useEffect, useMemo, useRef, useState } from "react";
import { useHistorySources } from "../lib/useHistorySources";
import { useAppLang } from "../lib/appLang";
import { librarySearchKey } from "../lib/librarySearch";
import { matchesLanguage } from "../lib/languageTag";
import type { Route } from "../lib/navigation";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import type { WatchReviewItem } from "../lib/watchReview";
import ChoiceGroup from "../coast/ChoiceGroup";
import { Glyph } from "../coast/studio/Glyph";
import { SavedDetail } from "./SavedPassages";
import { useSavedItems } from "./useSavedItems";
import "../coast/search.css";

const sections = ["All", "Books", "Shows", "Words", "Lines"] as const;
export function librarySearchScope(lang: string) {
  try {
    return JSON.stringify(["library", readingAccountScope(), lang]);
  } catch {
    return "";
  }
}
export default function LibrarySearch({ close }: { close: () => void }) {
  const lang = useAppLang();
  return (
    <SearchResults key={librarySearchScope(lang)} lang={lang} close={close} />
  );
}
function SearchResults({ lang, close }: { lang: string; close: () => void }) {
  const { books, error } = useReadingSummaries();
  const { items, failed, retry, setRetry } = useSavedItems(lang);
  const ready = useRef(false);
  const { container, saved, open } = useSearchList(
    librarySearchScope(lang),
    ready.current,
  );
  const [query, setQuery] = useState(saved?.query ?? "");
  const [filter, choose] = useState<(typeof sections)[number]>(
    sections.find((s) => s === saved?.filter) ?? "All",
  );
  const [selected, select] = useState<WatchReviewItem>();
  const [limit, setLimit] = useState(saved?.limit ?? 12);
  const [unfamiliar, setUnfamiliar] = useState(saved?.unfamiliar ?? false);
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [query, filter, books, unfamiliar],
  );
  const navigate = (route: Route) => {
    close();
    open({ query, filter, limit, unfamiliar }, route);
  };
  const needle = librarySearchKey(query);
  const has = (...fields: (string | undefined)[]) =>
    librarySearchKey(fields.join(" ")).includes(needle);
  const all = filter === "All";
  const onlyOne = unfamiliar && filter === "Lines";
  const search = useLibraryPassages(
    lang,
    books,
    items,
    query,
    filter === "Lines" || (all && !!needle),
    onlyOne,
  );
  ready.current = !search.pending && !!books && (!!items || failed);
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
      ? (items?.filter(
          (i) =>
            i.focus.trim() &&
            (has(i.focus, i.meaning) || search.matchesReading(i.focus)),
        ) ?? [])
      : [];
  const candidates = useMemo(
    () =>
      !onlyOne && (filter === "Lines" || (needle && all))
        ? (items?.filter(
            (i) => i.lineText && has(i.lineText, i.show, i.episodeTitle),
          ) ?? [])
        : [],
    [onlyOne, filter, needle, all, items],
  );
  const verified = useHistorySources(candidates);
  const lines = candidates.filter((item) => verified?.has(item));
  function entries(label: string, rows: WatchReviewItem[], word: boolean) {
    if (!rows.length) return null;
    return (
      <section>
        <header>
          <h2>{label}</h2>
          {word && (
            <button
              onClick={() => {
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
    <div ref={container} className="coast-search-page" data-coast-art="">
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
      {filter === "Lines" && (
        <>
          <button
            type="button"
            className="coast-search-knowledge"
            aria-pressed={unfamiliar}
            onClick={() => {
              setUnfamiliar(!unfamiliar);
              setLimit(12);
            }}
          >
            One unfamiliar word
          </button>
          <p>Use … between words to match a pattern, like もし…なら.</p>
          {onlyOne && !search.pending && !search.classified && (
            <p role="status">No word knowledge saved for this language yet.</p>
          )}
        </>
      )}
      {titles.length > 0 && (
        <>
          <h2>{needle ? "Titles" : "Recently opened"}</h2>
          {titles.slice(0, limit).map((b) => (
            <button
              className="coast-search-row"
              key={b.id}
              onClick={() => {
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
      {search.pending && (!error || books) && (
        <p role="status">Searching on this device…</p>
      )}
      {search.incomplete && (
        <p role="alert">
          Some local recordings are unavailable.{" "}
          <button onClick={search.retry}>Retry</button>
        </p>
      )}
      {message && <p role="alert">{message}</p>}
      {search.results.length > 0 && (
        <section>
          <header>
            <h2>On this device · {search.results.length}</h2>
          </header>
          {search.results.slice(0, limit).map(({ source, line }) => (
            <button
              key={JSON.stringify([source.id, line.index])}
              className="coast-search-row"
              disabled={opening}
              onClick={async () => {
                const current = ++generation.current;
                setOpening(true);
                setMessage("");
                try {
                  const route = await passageDestination(
                    new ReadingRepository(),
                    source,
                    line,
                  );
                  if (current === generation.current) navigate(route);
                } catch {
                  if (current === generation.current) {
                    setMessage(
                      "Check the saved copy. This line is unavailable.",
                    );
                    search.retry();
                  }
                } finally {
                  setOpening(false);
                }
              }}
            >
              <span>
                <span lang={line.lang}>{line.text}</span>
                {line.hint && <small>{line.hint}</small>}
                {line.match === "Translation" && (
                  <small lang="en">{line.translation}</small>
                )}
                <small>
                  {source.title} ·{" "}
                  {line.startMs === undefined
                    ? "Passage " + (line.index + 1)
                    : formatDuration(line.startMs)}{" "}
                  · {line.match}
                </small>
              </span>
              <Glyph name="Step" />
            </button>
          ))}
        </section>
      )}
      {entries("Saved lines", lines, false)}
      {failed && (
        <p role="alert">
          Saved items unavailable.{" "}
          <button onClick={() => setRetry(retry + 1)}>Retry</button>
        </p>
      )}
      {!error &&
        !failed &&
        !search.pending &&
        titles.length + words.length + lines.length + search.results.length ===
          0 && (
          <p role="status">{!items || !books ? "Searching…" : "No matches."}</p>
        )}
      {Math.max(
        titles.length,
        words.length,
        lines.length,
        search.results.length,
      ) > limit && <LoadMore count={limit} load={() => setLimit(limit + 25)} />}
      {selected && (
        <SavedDetail
          lang={lang}
          items={items}
          selected={selected}
          openRoute={navigate}
          onClose={() => select(undefined)}
        />
      )}
    </div>
  );
}
