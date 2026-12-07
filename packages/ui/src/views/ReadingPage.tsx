import { useEffect, useMemo, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { librarySearchKey } from "../lib/librarySearch";
import { ReadingRepository } from "../lib/readingRepository";
import { type ReadingSummary } from "../lib/reading";
import { navigate } from "../lib/navigation";
import "../reading.css";
import ReadingImport from "./ReadingImport";
import PageHeader from "./PageHeader";
import ReadingAudioStatus from "./ReadingAudioStatus";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { readingSample } from "../lib/readingSample";
export function useReadingLibraryFilters() {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  return { filter, setFilter, query, setQuery };
}
export default function ReadingPage({
  filter,
  setFilter,
  query,
  setQuery,
}: ReturnType<typeof useReadingLibraryFilters>) {
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [books, setBooks] = useState<ReadingSummary[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [serviceMissing, setServiceMissing] = useState(false),
    [status, setStatus] = useState("Loading your reading library…"),
    [adding, setAdding] = useState(false);
  const loadInFlight = useRef(false);
  async function load(sync = false) {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    setLoading(true);
    setStatus(
      sync ? "Syncing your reading library…" : "Loading your reading library…",
    );
    setError("");
    try {
      let r = await repository.list();
      setBooks(latestEpisodeReadings(r.books));
      if (!r.offline && r.pending && (await repository.syncAll())) {
        r = await repository.list();
        setBooks(latestEpisodeReadings(r.books));
      }
      setServiceMissing(!!r.serviceMissing);
      setStatus(
        r.serviceMissing
          ? "Cloud sync is unavailable. " +
              "You can add books and save progress on this device."
          : r.offline
            ? "Offline"
            : "",
      );
    } catch (e) {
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
        librarySearchKey(`${b.title} ${b.author}`).includes(needle),
      )
    : books;
  const visible = matching.filter(
    (b) =>
      b.lang === lang &&
      b.progress.archived === (filter === "archived") &&
      (filter !== "reading" || !b.progress.finished) &&
      (filter !== "finished" || b.progress.finished),
  );
  const continuing =
    filter === "finished" || filter === "archived"
      ? []
      : matching.filter(
          (b) =>
            !b.progress.finished &&
            !b.progress.archived &&
            (b.progress.startedAtMs !== undefined ||
              b.progress.sentence > 0 ||
              b.progress.audioMs > 0),
        );
  return (
    <section className="reading-library reading-home">
      <PageHeader
        title="Reading"
        actions={
          <button className="reading-primary" onClick={() => setAdding(true)}>
            ＋ Add a book
          </button>
        }
      />
      <button
        className="reading-from-shows"
        onClick={() => navigate({ page: "reading", shows: true })}
      >
        <span>
          <strong>Read from your shows</strong>
        </span>
        <span aria-hidden="true">→</span>
      </button>
      <h2>Your library</h2>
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
        <input
          aria-label="Search reading library"
          placeholder="Find a title or author"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {continuing.length > 0 && (
        <section aria-label="Continue reading" className="reading-continue">
          <h2>Continue reading</h2>
          <div className="reading-continue-grid">
            {continuing.map((book) => (
              <button
                className="reading-resume-card"
                key={book.id}
                onClick={() => navigate({ page: "reading", bookId: book.id })}
              >
                <strong>{book.title}</strong>
                <small>
                  {book.author && `${book.author} · `}
                  {Math.round(
                    (book.progress.sentence / book.sentenceCount) * 100,
                  )}
                  % read
                </small>
                <ReadingAudioStatus repository={repository} book={book} />
                {book.preview && <p>{book.preview}</p>}
              </button>
            ))}
          </div>
        </section>
      )}
      {!error && status && (
        <div className="reading-sync">
          <span role="status">{status}</span>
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
        {visible
          .filter((book) => !continuing.some((c) => c.id === book.id))
          .map((book) => (
            <article key={book.id} className="reading-book">
              <button
                className="reading-book-open"
                onClick={() => navigate({ page: "reading", bookId: book.id })}
              >
                <div className="reading-cover" aria-hidden="true">
                  <span>{book.lang.toUpperCase()}</span>
                  <strong>{book.title}</strong>
                  <span>READ</span>
                </div>
                <div className="reading-book-info">
                  <h2>{book.title}</h2>
                  <p>{book.author || "Your library"}</p>
                  <ReadingAudioStatus repository={repository} book={book} />
                  <progress
                    aria-label={`Reading progress for ${book.title}`}
                    value={
                      book.progress.finished
                        ? book.sentenceCount
                        : book.progress.sentence
                    }
                    max={book.sentenceCount}
                  />
                  <small>
                    {book.progress.finished
                      ? "Finished"
                      : Math.round(
                          (book.progress.sentence / book.sentenceCount) * 100,
                        ) + "% read"}{" "}
                    · {book.sentenceCount.toLocaleString()}{" "}
                    {book.sentenceCount === 1 ? "passage" : "passages"}
                  </small>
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
          ))}
      </div>
      {!visible.length && !continuing.length && !loading && !error && (
        <div className="reading-empty">
          <span aria-hidden="true">本</span>
          <h2>
            {needle
              ? "No matching books"
              : filter === "all"
                ? serviceMissing
                  ? "No books saved on this device"
                  : "Your library is empty"
                : filter === "reading"
                  ? "No books to read"
                  : `No ${filter} books`}
          </h2>
          {!needle && filter === "all" && (
            <p>Add a text, an audiobook, or an aligned transcript.</p>
          )}
          {needle ? (
            <button className="reading-primary" onClick={() => setQuery("")}>
              Clear search
            </button>
          ) : (
            filter === "all" && (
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
      {lang === "ja" && filter === "all" && !needle && (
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
      {adding && (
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
