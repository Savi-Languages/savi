import { useEffect, useMemo, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { ReadingRepository } from "../lib/readingRepository";
import { type ReadingSummary } from "../lib/reading";
import { navigate } from "../lib/navigation";
import "../reading.css";
import ReadingImport from "./ReadingImport";
import { readingSample } from "../lib/readingSample";
export default function ReadingPage() {
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [books, setBooks] = useState<ReadingSummary[]>([]),
    [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [status, setStatus] = useState("Loading your reading library…"),
    [adding, setAdding] = useState(false);
  async function load(sync = false) {
    setError("");
    try {
      if (sync) await repository.syncAll();
      const r = await repository.list();
      setBooks(r.books.sort((a, b) => b.updatedAtMs - a.updatedAtMs));
      setStatus(
        r.offline
          ? "Offline · showing books saved on this device"
          : r.pending
            ? `${r.pending} change${r.pending === 1 ? "" : "s"} waiting to sync`
            : "Library synced",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not open your reading library.",
      );
      setStatus("");
    }
  }
  useEffect(() => {
    void load();
    const online = () => void load(true);
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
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
      <div className="reading-sync">
        <span role="status">{status}</span>
        <button onClick={() => void load(true)}>Sync now</button>
      </div>
      {error && (
        <p role="alert" className="reading-error">
          {error} <button onClick={() => void load()}>Retry</button>
        </p>
      )}
      <div className="reading-grid">
        {visible.map((book) => (
          <article key={book.id} className="reading-book">
            <button
              className="reading-book-open"
              onClick={() => navigate({ page: "reading", bookId: book.id })}
            >
              <div className="reading-cover" aria-hidden="true">
                <span>{book.lang.toUpperCase()}</span>
                <strong>{book.title.slice(0, 10)}</strong>
                <span>{book.durationMs ? "READ + LISTEN" : "READ"}</span>
              </div>
              <div className="reading-book-info">
                <h2>{book.title}</h2>
                <p>{book.author || "Your library"}</p>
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
                    : `${Math.round((book.progress.sentence / book.sentenceCount) * 100)}% read`}{" "}
                  · {book.sentenceCount.toLocaleString()} passages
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
      {!visible.length && !status.startsWith("Loading") && (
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
              : "Add text and its audiobook, or start with a transcript. Your place follows your Savi account."}
          </p>
          {query ? (
            <button className="reading-primary" onClick={() => setQuery("")}>Clear search</button>
          ) : filter === "all" && (
            <button className="reading-primary" onClick={() => setAdding(true)}>
              Add your first book
            </button>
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
