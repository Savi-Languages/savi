import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useRef, useState } from "react";
import { langName, useAppLang } from "../lib/appLang";
import { matchesLanguage } from "../lib/languageTag";
import { librarySearchKey } from "../lib/librarySearch";
import {
  ReadingRepository,
  readingAccessDenied,
} from "../lib/readingRepository";
import { type ReadingSummary } from "../lib/reading";
import { navigate, routeToPath } from "../lib/navigation";
import "../reading.css";
import ReadingImport from "./ReadingImport";
import LibraryHeader from "./LibraryHeader";
import Icon from "./Icon";
import ReadingAudioStatus, {
  type LocalReadingAudio,
} from "./ReadingAudioStatus";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { READING_SAMPLE_ID, readingSample } from "../lib/readingSample";

function started({ progress }: ReadingSummary) {
  return (
    progress.startedAtMs !== undefined ||
    progress.sentence > 0 ||
    progress.audioMs > 0
  );
}
function inProgress(book: ReadingSummary) {
  return !book.progress.finished && !book.progress.archived && started(book);
}
function shelfProgress(book: ReadingSummary) {
  const { progress, sentenceCount } = book;
  const total = sentenceCount.toLocaleString();
  const length = total + (sentenceCount === 1 ? " passage" : " passages");
  if (progress.finished) return "Finished · " + length;
  if (!sentenceCount || !started(book)) return length;
  const current = Math.min(sentenceCount, Math.max(1, progress.sentence + 1));
  return `Passage ${current.toLocaleString()} of ${total}`;
}
export function useReadingLibraryState(active: boolean) {
  const [filter, setFilter] = useState("all");
  const [details, setDetails] = useState(false);
  const [expandedShow, setExpandedShow] = useState<string>();
  const [query, setQuery] = useState("");
  const returnTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!active) {
      returnTarget.current = null;
      setExpandedShow(undefined);
    }
  }, [active]);
  return {
    expandedShow,
    setExpandedShow,
    filter,
    setFilter,
    query,
    setQuery,
    returnTarget,
    details,
    setDetails,
  };
}
export default function ReadingPage({
  // Temporarily hide manual imports. Keep the importer for capture flows.
  allowBookImport = false,
  expandedShow,
  setExpandedShow,
  filter,
  setFilter,
  query,
  setQuery,
  returnTarget,
  details,
  setDetails,
}: ReturnType<typeof useReadingLibraryState> & { allowBookImport?: boolean }) {
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [books, setBooks] = useState<ReadingSummary[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [serviceMissing, setServiceMissing] = useState(false),
    [status, setStatus] = useState("Loading your reading library…"),
    [adding, setAdding] = useState(false);
  const loadInFlight = useRef(false);
  const initialLoad = useRef(true);
  const [localAudio, setLocalAudio] = useState<LocalReadingAudio>("checking");
  useEffect(() => {
    if (!details) return;
    const ids = books.filter((book) => !book.source).map((book) => book.id);
    if (!ids.length) return;
    let active = true;
    void repository.localAudioIds(ids).then(
      (local) => {
        if (active) setLocalAudio(local);
      },
      () => {
        if (active) setLocalAudio("error");
      },
    );
    return () => {
      active = false;
    };
  }, [books, repository, details]);
  function shelfLink(destination: { bookId: string }) {
    const route = { page: "reading" as const, ...destination };
    const path = routeToPath(route);
    return {
      "data-scroll-anchor": "",
      onClick() {
        returnTarget.current = path;
        navigate(route);
      },
      ref(button: HTMLButtonElement | null) {
        if (!button || returnTarget.current !== path) return;
        returnTarget.current = null;
        if (document.activeElement === document.body)
          button.focus({ preventScroll: true });
      },
    };
  }
  async function load(sync = false) {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    const first = initialLoad.current;
    initialLoad.current = false;
    let showingPreview = false;
    setLoading(true);
    if (sync) setStatus("Syncing your reading library…");
    setError("");
    try {
      const showCached = (cached: ReadingSummary[]) => {
        showingPreview = true;
        setBooks(latestEpisodeReadings(cached));
        setStatus("");
      };
      let r = await repository.list(first ? showCached : undefined);
      showingPreview = false;
      setBooks(latestEpisodeReadings(r.books));
      if (!r.offline && r.pending && (await repository.syncAll(r.candidates))) {
        r = await repository.list();
        setBooks(latestEpisodeReadings(r.books));
      }
      setServiceMissing(!!r.serviceMissing);
      setStatus(
        r.serviceMissing
          ? "Cloud sync is unavailable. Progress is saved on this device."
          : r.offline
            ? "Offline"
            : "",
      );
    } catch (e) {
      if (showingPreview || readingAccessDenied(e)) setBooks([]);
      setError(
        e instanceof Error ? e.message : "Could not open your reading library.",
      );
      setStatus("");
    } finally {
      loadInFlight.current = false;
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    const online = () => void load(true);
    const resume = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [repository]);
  async function restore(book: ReadingSummary) {
    try {
      const c = await repository.open(book.id);
      await repository.save(book.id, { ...c.record.progress, archived: false });
      await load();
    } catch (e) {
      setError(String(e));
    }
  }
  const needle = librarySearchKey(query);
  const matching = needle
    ? books.filter((b) =>
        librarySearchKey(
          `${b.title} ${b.author} ${b.source?.showTitle ?? ""}`,
        ).includes(needle),
      )
    : books;
  const shelf = matching.filter(
    (b) => matchesLanguage(b.lang, lang) || inProgress(b),
  );
  const visible = shelf.filter(
    (b) =>
      b.progress.archived === (filter === "archived") &&
      (filter !== "reading" || !b.progress.finished) &&
      (filter !== "finished" || b.progress.finished),
  );
  const titles = new Set<string>();
  const duplicateTitles = new Set<string>();
  for (const book of visible) {
    if (titles.has(book.title)) duplicateTitles.add(book.title);
    titles.add(book.title);
  }
  function bookLabel(book: ReadingSummary, title = book.title) {
    return (
      <>
        <strong>{title}</strong>
        {(details || duplicateTitles.has(book.title)) && book.author && (
          <small>{book.author}</small>
        )}
        {!matchesLanguage(book.lang, lang) && (
          <small>{langName(book.lang)}</small>
        )}
        {details && (
          <>
            <small>{shelfProgress(book)}</small>
            <ReadingAudioStatus localAudio={localAudio} book={book} />
          </>
        )}
      </>
    );
  }
  const shows = new Map<string, ReadingSummary[]>();
  for (const book of visible) {
    if (!book.source) continue;
    const key = book.source.showKey;
    const group = shows.get(key);
    if (group) group.push(book);
    else shows.set(key, [book]);
  }
  const continuing: ReadingSummary[] = [];
  const continuingShows = new Set<string>();
  for (const book of visible.filter(inProgress)) {
    if (book.source && continuingShows.has(book.source.showKey)) continue;
    continuing.push(book);
    if (book.source) continuingShows.add(book.source.showKey);
    if (continuing.length === 3) break;
  }
  function bookRow(book: ReadingSummary, title = book.title) {
    return (
      <article key={book.id} className="reading-book">
        <button
          className="reading-book-open"
          {...shelfLink({ bookId: book.id })}
        >
          <span className="library-spine">
            <Icon name="book" size={20} />
          </span>
          <div className="reading-book-info">
            {bookLabel(book, title)}
            {details && inProgress(book) && book.preview && (
              <p lang={book.lang}>{book.preview}</p>
            )}
          </div>
        </button>
        {filter === "archived" && (
          <button
            className="reading-restore"
            onClick={() => void restore(book)}
          >
            Restore to library
          </button>
        )}
      </article>
    );
  }
  function showRow(key: string, episodes: ReadingSummary[]) {
    const title = episodes[0].source!.showTitle;
    const expanded = expandedShow === key;
    return (
      <section key={key} className="reading-show-group">
        <button
          type="button"
          aria-expanded={expanded}
          className="reading-show-toggle"
          onClick={() => setExpandedShow(expanded ? undefined : key)}
        >
          <span className="library-spine">
            <Icon name="headphones" size={20} />
          </span>
          <strong>{title}</strong>
          <Icon name="forward" size={17} />
        </button>
        {expanded &&
          [...episodes]
            .sort((a, b) =>
              a.title.localeCompare(b.title, undefined, { numeric: true }),
            )
            .map((book) =>
              bookRow(
                book,
                book.title.startsWith(title + " ")
                  ? book.title.slice(title.length + 1)
                  : book.title,
              ),
            )}
      </section>
    );
  }
  const onlyArchived = filter === "all" && shelf.length > 0 && !visible.length;
  const emptyShelf = onlyArchived
    ? "Your books are archived"
    : books.length
      ? "No books in this language"
      : serviceMissing
        ? "No books saved on this device"
        : "No books yet";
  const offerSample =
    !error &&
    matchesLanguage(lang, "ja") &&
    filter === "all" &&
    !needle &&
    (books.length > 0 || !loading) &&
    !books.some((book) => book.id === READING_SAMPLE_ID);
  return (
    <section className="reading-library reading-home">
      <LibraryHeader
        shelf="books"
        actions={
          allowBookImport && (
            <button className="reading-primary" onClick={() => setAdding(true)}>
              ＋ Add a book
            </button>
          )
        }
      />
      <div className="reading-toolbar">
        <div className="reading-tabs" role="group" aria-label="Reading status">
          {[
            ["all", "reading"],
            ["finished", "archived"],
          ].map((pair) => (
            <div className="reading-filter-pair" key={pair[0]}>
              {pair.map((f) => (
                <button
                  key={f}
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                >
                  {f[0].toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="reading-shelf-search">
          <div className="library-search">
            <Icon name="search" size={19} />
            <input
              aria-label="Search reading library"
              placeholder="Find a title or author"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            aria-label="Book details"
            title="Book details"
            aria-pressed={details}
            onClick={() => setDetails(!details)}
          >
            <Icon name="sliders" size={18} />
          </button>
        </div>
      </div>
      {continuing.length > 0 && (
        <section aria-label="Continue reading" className="reading-continue">
          <h2>Continue reading</h2>
          <div className="reading-continue-grid">
            {continuing.map((book) =>
              book.source ? (
                showRow(book.source.showKey, shows.get(book.source.showKey)!)
              ) : (
                <button
                  className="reading-resume-card"
                  key={book.id}
                  {...shelfLink({ bookId: book.id })}
                >
                  <span className="library-spine">
                    <Icon name="book" size={20} />
                  </span>
                  <div className="reading-book-info">
                    {bookLabel(book)}
                    {details && book.preview && (
                      <p lang={book.lang}>{book.preview}</p>
                    )}
                  </div>
                  <Icon name="forward" size={17} />
                </button>
              ),
            )}
          </div>
        </section>
      )}
      {!error && status && (
        <div className="reading-sync">
          <span role="status">
            {loading ? <LoadingLabel>{status}</LoadingLabel> : status}
          </span>
          {serviceMissing && !loading && (
            <button onClick={() => void load(true)}>Retry sync</button>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="reading-error reading-library-error">
          <p>{error}</p>
          <button disabled={loading} onClick={() => void load(true)}>
            Retry
          </button>
        </div>
      )}
      <div className="reading-grid">
        {[...shows]
          .filter(([key]) => !continuingShows.has(key))
          .map(([key, episodes]) => showRow(key, episodes))}
        {visible
          .filter(
            (book) => !book.source && !continuing.some((c) => c.id === book.id),
          )
          .map((book) => bookRow(book))}
      </div>
      {!visible.length && !continuing.length && !loading && !error && (
        <div className="reading-empty">
          <span aria-hidden="true">本</span>
          <h2>
            {needle
              ? "No matching books"
              : filter === "all"
                ? emptyShelf
                : filter === "reading"
                  ? "No books to read"
                  : `No ${filter} books`}
          </h2>
          {allowBookImport && !needle && filter === "all" && !books.length && (
            <p>Add a text, an audiobook, or an aligned transcript.</p>
          )}
          {needle ? (
            <button className="reading-primary" onClick={() => setQuery("")}>
              Clear search
            </button>
          ) : onlyArchived ? (
            <button
              className="reading-primary"
              onClick={() => setFilter("archived")}
            >
              View archived books
            </button>
          ) : (
            allowBookImport &&
            filter === "all" &&
            !books.length && (
              <button
                className="reading-primary"
                onClick={() => setAdding(true)}
              >
                {serviceMissing ? "Add a book" : "Add your first book"}
              </button>
            )
          )}
        </div>
      )}
      {offerSample && (
        <button
          className="reading-sample"
          onClick={() =>
            void (async () => {
              try {
                const sample = readingSample();
                await repository.add(sample);
                navigate({ page: "reading", bookId: sample.id });
              } catch (e) {
                setError(String(e));
              }
            })()
          }
        >
          Read an original Savi short story
        </button>
      )}
      {allowBookImport && adding && (
        <ReadingImport
          lang={lang}
          repository={repository}
          onClose={() => setAdding(false)}
          onAdded={(id) => navigate({ page: "reading", bookId: id })}
        />
      )}
    </section>
  );
}
