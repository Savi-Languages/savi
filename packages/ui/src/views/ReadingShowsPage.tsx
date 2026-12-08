import LoadingLabel from "./LoadingLabel";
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
import { langName, useAppLang } from "../lib/appLang";
import { matchesLanguage } from "../lib/languageTag";
import { goBack, navigate } from "../lib/navigation";
import { findShowKey } from "../lib/episodeRoute";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { ReadingSummary } from "../lib/reading";
import { toSaviError, type SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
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
  const openAttempt = useRef(0);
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
  const [openFailure, setOpenFailure] = useState<{
    key: string;
    fault: SaviError;
  } | null>(null);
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
    () =>
      knownKey ??
      (pendingShow && catalog
        ? findShowKey(catalog.episodes, pendingShow)
        : undefined),
    [knownKey, pendingShow, catalog],
  );
  const inShow = Boolean(showKey || pendingShow);
  useEffect(() => {
    setBusy("");
    setOpenFailure(null);
    return () => {
      openAttempt.current++;
    };
  }, [showKey, scope, lang]);
  const all = catalog?.episodes ?? [];
  const groups = showGroups(all);
  const matchesScope = (e: LibraryEpisode) =>
    scope === "all" || matchesLanguage(e.lang, lang) || e.lang === null;
  const shows = buildShowLibrary(all.filter(matchesScope), groups).shows;
  const single = singleEpisodeId(showKey);
  const showEpisodes = all.filter((e) =>
    single !== undefined ? e.id === single : groups.keyFor(e) === showKey,
  );
  const rows = orderedReadingEpisodes(showEpisodes.filter(matchesScope));
  const first = showEpisodes[0];
  const title = first && (groups.labelFor(first) ?? displayTitle(first));
  const showScope = (inShow ? showEpisodes : all).some(
    (ep) => ep.lang && !matchesLanguage(ep.lang, lang),
  );
  const commonLang =
    rows[0]?.lang && rows.every((e) => e.lang === rows[0].lang)
      ? rows[0].lang
      : undefined;
  async function open(ep: LibraryEpisode) {
    const key = readingEpisodeKey(ep);
    if (busy === key) return;
    const attempt = ++openAttempt.current;
    setBusy(key);
    setOpenFailure(null);
    try {
      const record = await prepareEpisodeReading(repository, ep);
      if (attempt === openAttempt.current)
        navigate({ page: "reading", bookId: record.document.id, showKey });
    } catch (e) {
      if (attempt === openAttempt.current)
        setOpenFailure({
          key,
          fault: toSaviError(e, {
            component: "ui.readingShowsPage",
            code: "reading_unloadable",
          }),
        });
    } finally {
      if (attempt === openAttempt.current) setBusy("");
    }
  }
  return (
    <section className="reading-library">
      <button className="reading-show-back" onClick={goBack}>
        ← {inShow ? "Your shows" : "Reading"}
      </button>
      <header className="reading-library-head">
        <div>
          <h1>{title || (inShow ? "Episodes" : "Read from your shows")}</h1>
          {inShow && rows.length > 0 && (
            <p>
              {rows.length} {rows.length === 1 ? "episode" : "episodes"}
              {commonLang && (
                <>
                  {" "}
                  · <span lang={commonLang}>{langName(commonLang)}</span>
                </>
              )}
            </p>
          )}
        </div>
        {(showScope || scope !== "all") && (
          <label className="reading-show-scope">
            Language
            <select
              aria-label="Show reading language"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="all">All languages</option>
              <option value="current">{langName(lang)}</option>
            </select>
          </label>
        )}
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
      {!catalog && !error && (
        <p role="status">
          <LoadingLabel>Loading your shows…</LoadingLabel>
        </p>
      )}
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
            const language = !commonLang && ep.lang;
            const percent =
              book &&
              Math.min(
                99,
                Math.round(
                  (book.progress.sentence / Math.max(1, book.sentenceCount)) *
                    100,
                ),
              );
            const progress = book?.progress.finished
              ? "Finished"
              : percent
                ? `${percent}% read`
                : book
                  ? "Started"
                  : "";
            return (
              <div key={key}>
                <button
                  disabled={busy === key}
                  className="reading-episode-row"
                  onClick={() => void open(ep)}
                >
                  <span>
                    <strong>{episodeLabel(ep)}</strong>
                    {(language || progress) && (
                      <small>
                        {language && (
                          <span lang={language}>{langName(language)}</span>
                        )}
                        {language && progress && " · "}
                        {progress}
                      </small>
                    )}
                  </span>
                  <span className="reading-episode-action">
                    {busy === key ? (
                      <span role="status">
                        <LoadingLabel>Opening…</LoadingLabel>
                      </span>
                    ) : (
                      <span aria-hidden="true">›</span>
                    )}
                  </span>
                </button>
                {openFailure?.key === key && (
                  <div className="reading-episode-failure">
                    <FaultNotice fault={openFailure.fault} />
                    <button onClick={() => void open(ep)}>Retry</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {catalog &&
        !(inShow ? rows : shows).length &&
        !error &&
        (catalog.warnings.length ? (
          <button onClick={() => setRevision((v) => v + 1)}>Retry</button>
        ) : (
          <p>
            {scope === "current"
              ? "No titles in this language. Try All languages."
              : inShow
                ? "This show has no saved episodes."
                : "Capture a show on a computer or connect Drive in Settings."}
          </p>
        ))}
    </section>
  );
}
