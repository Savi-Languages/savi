import { useEffect, useMemo, useRef, useState } from "react";
import { ReadingRepository } from "../lib/readingRepository";
import {
  loadReadingCatalog,
  prepareEpisodeReading,
} from "../lib/episodeReadingLibrary";
import {
  latestEpisodeReadings,
  orderedReadingEpisodes,
  readingEpisodeKey,
} from "../lib/episodeReading";
import { displayTitle, episodeLabel, showGroups } from "../lib/episodeDisplay";
import { useAppLang } from "../lib/appLang";
import { goBack, navigate } from "../lib/navigation";
import { findShowKey } from "../lib/episodeRoute";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { ReadingSummary } from "../lib/reading";
import { ShowShelf, type ShowSearch } from "./RelistenPage";
import { buildShowLibrary, singleEpisodeId } from "../lib/showLibrary";
import "../reading.css";
export default function ReadingShowsPage({
  showKey: knownKey,
  pendingShow,
  search,
}: {
  showKey?: string;
  pendingShow?: string;
  search: ShowSearch;
}) {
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
  const showKey = useMemo(
    () => knownKey ?? (pendingShow && catalog
      ? findShowKey(catalog.episodes, pendingShow)
      : undefined),
    [knownKey, pendingShow, catalog],
  );
  const inShow = Boolean(showKey || pendingShow);
  const episodes =
    catalog?.episodes.filter(
      (e) => scope === "all" || e.lang === lang || e.lang === null,
    ) ?? [];
  const groups = showGroups(episodes),
    shows = buildShowLibrary(episodes).shows;
  const selected = showKey ? shows.find((s) => s.key === showKey) : undefined;
  const single = singleEpisodeId(showKey);
  const rows = orderedReadingEpisodes(
    episodes.filter((e) =>
      single !== undefined ? e.id === single : groups.keyFor(e) === showKey,
    ),
  );
  const title = selected?.label ?? (single && rows[0] && displayTitle(rows[0]));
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
        onClick={goBack}
      >
        ← {inShow ? "Your shows" : "Reading"}
      </button>
      <header className="reading-library-head">
        <div>
          <h1>
            {title || (inShow ? "Episodes" : "Read from your shows")}
          </h1>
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
      {!inShow ? (
        <ShowShelf
          shows={shows}
          search={search}
          onOpen={(key) =>
            navigate({ page: "reading", shows: true, showKey: key })
          }
        />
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
      {catalog && !(inShow ? rows : shows).length && !error && (
        catalog.warnings.length ? (
          <button onClick={() => setRevision((v) => v + 1)}>Retry</button>
        ) : (
          <p>
            {scope === "current"
              ? "No titles in this language. Try All languages."
              : inShow
                ? "This show has no saved episodes."
                : "Capture a show on a computer or connect Drive in Settings."}
          </p>
        )
      )}
    </section>
  );
}
