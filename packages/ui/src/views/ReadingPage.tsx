import { useEffect, useMemo, useRef, useState } from "react";
import { useTranscriptSync } from "../lib/transcriptSyncSettings";
import { useAppLang } from "../lib/appLang";
import { ReadingRepository } from "../lib/readingRepository";
import { type ReadingSummary } from "../lib/reading";
import { navigate } from "../lib/navigation";
import "../reading.css";
import ReadingImport from "./ReadingImport";
import ReadingAudioStatus from "./ReadingAudioStatus";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { readingSample } from "../lib/readingSample";
export default function ReadingPage() {
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [books, setBooks] = useState<ReadingSummary[]>([]),
    [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [status, setStatus] = useState("Loading your reading library…"),
    [adding, setAdding] = useState(false);
  const loadInFlight = useRef(false);
  const syncQueued = useRef(false);
  const { enabled } = useTranscriptSync();
  const wasEnabled = useRef(enabled);
  async function load(sync = false) {
    if (loadInFlight.current) {
      if (sync) syncQueued.current = true;
      return;
    }
    loadInFlight.current = true;
    setLoading(true);
    setStatus(
      sync ? "Syncing your reading library…" : "Loading your reading library…",
    );
    setError("");
    try {
      if (!sync) {
        await repository.listCached().then(
          ({ books: cached }) => {
            if (!cached.length) return;
            setBooks(latestEpisodeReadings(cached));
            setLoading(false);
            setStatus("Refreshing your reading library…");
          },
          () => {},
        );
      }
      if (sync) await repository.syncAll();
      const r = await repository.list();
      setBooks(latestEpisodeReadings(r.books));
      // Local progress and background synchronization are normal reader
      // behavior, not a status task the learner needs to manage.
      setStatus(r.offline ? "Offline" : "");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not open your reading library.",
      );
      setStatus("");
    } finally {
      loadInFlight.current = false;
      if (syncQueued.current) {
        syncQueued.current = false;
        void load(true);
      } else setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    const online = () => void load(true);
    window.addEventListener("online", online);
    return () => {
      syncQueued.current = false;
      window.removeEventListener("online", online);
    };
  }, [repository]);
  useEffect(() => {
    // An online event can arrive before live consent has been checked.
    if (enabled && !wasEnabled.current) void load(true);
    wasEnabled.current = enabled;
  }, [enabled]);
  async function restore(book: ReadingSummary) {
    try {
      await repository.open(book.id);
      await repository.save(book.id, (current) => ({
        ...current,
        archived: false,
      }));
      await load();
    } catch (e) {
      setError(String(e));
    }
  }
  const visible = books.filter(
    (b) =>
      b.lang === lang &&
      b.progress.archived === (filter === "archived") &&
      (filter !== "reading" || !b.progress.finished) &&
      (filter !== "finished" || b.progress.finished) &&
      `${b.title} ${b.author}`
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
  );
  const continuing = books.filter(
    (b) =>
      !b.progress.finished &&
      !b.progress.archived &&
      `${b.title} ${b.author}`
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()) &&
      (b.progress.startedAtMs !== undefined ||
        b.progress.sentence > 0 ||
        b.progress.audioMs > 0),
  );
  return (
    <section className="reading-library">
      <header className="reading-library-head">
        <div>
          <p className="reading-eyebrow">YOUR WORDS, IN CONTEXT</p>
          <h1>Reading</h1>
          <p>Read at your pace. Listen a little closer.</p>
        </div>
        <button className="reading-primary" onClick={() => setAdding(true)}>
          ＋ Add a book
        </button>
      </header>
      {continuing.length > 0 &&
        filter !== "finished" &&
        filter !== "archived" && (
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
                    {book.author && book.author + " · "}
                    {Math.round(
                      (book.progress.sentence / book.sentenceCount) * 100,
                    )}
                    % read
                  </small>
                  {!book.source && (
                    <ReadingAudioStatus repository={repository} book={book} />
                  )}
                  {book.preview && <p>{book.preview}</p>}
                  <span className="reading-resume-action">
                    Continue reading →
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      <button
        className="reading-from-shows"
        onClick={() => navigate({ page: "reading", shows: true })}
      >
        <span>
          <strong>Read from your shows</strong>
          <small>Your saved shows and episodes, ready to read.</small>
        </span>
        <span aria-hidden="true">→</span>
      </button>
      <h2>Your library</h2>
      <div className="reading-toolbar">
        <div className="reading-tabs" role="group" aria-label="Reading status">
          {["all", "reading", "finished", "archived"].map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {f[0].toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
        <input
          aria-label="Search reading library"
          placeholder="Find a title or author"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {lang === "ja" && (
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
      {!error && status && (
        <div className="reading-sync">
          <span role="status">{status}</span>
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
            {query
              ? "No matching books"
              : filter === "all"
                ? "A place for your next good read"
                : "Nothing here yet"}
          </h2>
          <p>
            {query
              ? "Try a different title or author, or clear your search."
              : "Add text and its audiobook, or start with a transcript. " +
                "Your place follows your Savi account."}
          </p>
          {query ? (
            <button className="reading-primary" onClick={() => setQuery("")}>
              Clear search
            </button>
          ) : (
            filter === "all" && (
              <button
                className="reading-primary"
                onClick={() => setAdding(true)}
              >
                Add your first book
              </button>
            )
          )}
        </div>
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
