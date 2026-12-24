import { useEffect, useMemo, useRef, useState } from "react";
import { ReadingRepository } from "../lib/readingRepository";
import {
  loadCachedReadingCatalog,
  loadReadingCatalog,
  prepareEpisodeReading,
} from "../lib/episodeReadingLibrary";
import {
  latestEpisodeReadings,
  orderedReadingEpisodes,
  readingEpisodeKey,
} from "../lib/episodeReading";
import { episodeLabel, showGroups } from "../lib/episodeDisplay";
import { useAppLang } from "../lib/appLang";
import { navigate } from "../lib/navigation";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { ReadingSummary } from "../lib/reading";
import { ShowTile } from "./RelistenPage";
import { buildShowLibrary } from "../lib/showLibrary";
import "../reading.css";
export default function ReadingShowsPage({ showKey }: { showKey?: string }) {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [catalog, setCatalog] = useState<Awaited<
    ReturnType<typeof loadReadingCatalog>
  > | null>(null);
  const [books, setBooks] = useState<ReadingSummary[]>([]),
    [scope, setScope] = useState("all"),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    setError("");
    void loadCachedReadingCatalog(repository)
      .then((cached) => {
        if (alive && cached.episodes.length) setCatalog(cached);
      })
      .catch(() => {});
    void loadReadingCatalog(repository)
      .then((r) => {
        if (alive) setCatalog(r);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    void repository
      .list()
      .then((r) => {
        if (alive) setBooks(latestEpisodeReadings(r.books));
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [repository, revision]);
  const episodes =
    catalog?.episodes.filter(
      (e) => scope === "all" || e.lang === lang || e.lang === null,
    ) ?? [];
  const groups = showGroups(episodes),
    shows = buildShowLibrary(episodes).shows;
  const selected = showKey ? shows.find((s) => s.key === showKey) : undefined;
  const rows = orderedReadingEpisodes(
    episodes.filter((e) => (groups.keyFor(e) ?? `episode:${e.id}`) === showKey),
  );
  async function open(ep: LibraryEpisode) {
    if (busy) return;
    setBusy(readingEpisodeKey(ep));
    setError("");
    try {
      const record = await prepareEpisodeReading(repository, ep);
      if (alive.current)
        navigate({ page: "reading", bookId: record.document.id, showKey });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="reading-library">
      <button
        className="reading-show-back"
        onClick={() =>
          navigate(
            showKey ? { page: "reading", shows: true } : { page: "reading" },
          )
        }
      >
        ← {showKey ? "Your shows" : "Reading"}
      </button>
      <header className="reading-library-head">
        <div>
          <h1>
            {selected?.label ?? (showKey ? "Episodes" : "Read from your shows")}
          </h1>
          <p>Read the dialogue. Keep your place. Hear the original voices.</p>
        </div>
        <label className="reading-show-scope">
          Language
          <select
            aria-label="Show reading language"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="all">All languages</option>
            <option value="current">{lang.toUpperCase()}</option>
          </select>
        </label>
      </header>
      {error && (
        <div role="alert" className="reading-error">
          {error}{" "}
          <button onClick={() => setRevision((v) => v + 1)}>Retry</button>
        </div>
      )}
      {catalog?.warnings.map((w) => (
        <p role="status" key={w}>
          {w}
        </p>
      ))}
      {!catalog && !error && <p role="status">Loading your shows…</p>}
      {!showKey ? (
        <div className="reading-shows-grid">
          {shows.map((s) => (
            <ShowTile
              key={s.key}
              show={s}
              onOpen={() =>
                navigate({ page: "reading", shows: true, showKey: s.key })
              }
            />
          ))}
        </div>
      ) : (
        <div className="reading-show-episodes">
          {rows.map((ep) => {
            const key = readingEpisodeKey(ep),
              book = books.find(
                (b) => b.source?.episodeKey === key && !b.progress.archived,
              );
            return (
              <button
                key={key}
                disabled={!!busy}
                className="reading-episode-row"
                onClick={() => void open(ep)}
              >
                <span>
                  <strong>{episodeLabel(ep)}</strong>
                  <small>
                    {ep.lang?.toUpperCase() ?? "Language from subtitles"} ·{" "}
                    {book?.progress.finished
                      ? "Finished"
                      : book
                        ? Math.round(
                            (book.progress.sentence / book.sentenceCount) * 100,
                          ) + "% read"
                        : "Not started"}
                  </small>
                </span>
                <span>
                  {busy === key
                    ? "Opening…"
                    : book?.progress.finished
                      ? "Read again →"
                      : book
                        ? "Continue →"
                        : "Start reading →"}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {catalog && !(showKey ? rows : shows).length && (
        <p>
          No saved {showKey ? "episodes" : "shows"} in this view. Capture a show
          on your computer or connect your existing Drive library in Settings.
        </p>
      )}
    </section>
  );
}
