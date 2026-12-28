import { useTranscriptSync } from "../lib/transcriptSyncSettings";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import BookCover from "./BookCover";
import { readingPercent } from "../lib/reading";
import Downloads from "./Downloads";
import BookDisplay, { sortShelf, type Order } from "./BookDisplay";
import ReadingImport from "./ReadingImport";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { langName, useAppLang } from "../lib/appLang";
import { matchesLanguage } from "../lib/languageTag";
import { librarySearchKey } from "../lib/librarySearch";
import {
  readingAccountScope,
  ReadingRepository,
  readingAccessDenied,
} from "../lib/readingRepository";
import { type ReadingSummary } from "../lib/reading";
import { navigate, routeToPath } from "../lib/navigation";
import "../reading.css";

import CoastPage from "./CoastPage";
import { Shows } from "./studio/Shows";
import "../coast/shelves.css";
import "../coast/book-details.css";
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
export function inProgress(book: ReadingSummary) {
  return !book.progress.finished && !book.progress.archived && started(book);
}
export function shelfProgress(book: ReadingSummary) {
  const { progress, sentenceCount } = book;
  const total = sentenceCount.toLocaleString();
  const length = total + (sentenceCount === 1 ? " passage" : " passages");
  if (progress.finished) return "Finished · " + length;
  if (!sentenceCount || !started(book)) return length;
  const current = Math.min(sentenceCount, Math.max(1, progress.sentence + 1));
  return `Passage ${current.toLocaleString()} of ${total}`;
}
export function useReadingLibraryState(active: boolean) {
  const scope = readingAccountScope();
  const [group, setGroup] = useState(true);
  const [order, sort] = useState<Order>("Recently opened");
  const [filter, setFilter] = useState("all");
  const [details, setDetails] = useState(false);
  const [owner, setOwner] = useState<string>();
  useEffect(() => {
    let prefs: Partial<{ group: boolean; details: boolean; order: Order }> = {};
    try {
      prefs =
        JSON.parse(localStorage.getItem("soak.shelf." + scope) || "{}") || {};
    } catch {}

    setGroup(prefs.group !== false);
    setDetails(prefs.details === true);
    sort(
      prefs.order && ["Title", "Progress", "Level"].includes(prefs.order)
        ? prefs.order
        : "Recently opened",
    );
    setOwner(scope);
  }, [scope]);
  useEffect(() => {
    if (owner !== scope) return;
    try {
      localStorage.setItem(
        "soak.shelf." + scope,
        JSON.stringify({ group, details, order }),
      );
    } catch {}
  }, [owner, scope, group, details, order]);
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
    group,
    setGroup,
    order,
    sort,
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
  // The full shell also exposes import through the library toolbar.
  downloads = false,
  allowBookImport = false,
  group,
  setGroup,
  order,
  sort,
  expandedShow,
  setExpandedShow,
  filter,
  setFilter,
  query,
  setQuery,
  returnTarget,
  details,
  setDetails,
}: ReturnType<typeof useReadingLibraryState> & {
  allowBookImport?: boolean;
  downloads?: boolean;
}) {
  const [display, openDisplay] = useState(false);
  const [onlineOnly, setOnlineOnly] = useState<ReadingSummary[]>([]);
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [books, setBooks] = usePageSnapshot<ReadingSummary[]>("books", []),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [serviceMissing, setServiceMissing] = useState(false),
    [status, setStatus] = useState(
      books.length ? "" : "Loading your reading library…",
    ),
    [adding, setAdding] = useState(false);
  const loadInFlight = useRef(false);
  const syncQueued = useRef(false);
  const { enabled } = useTranscriptSync();
  const wasEnabled = useRef(enabled);
  const initialLoad = useRef(true);
  const shelfElement = useRef<HTMLElement>(null);
  const [localAudio, setLocalAudio] = usePageSnapshot<LocalReadingAudio>(
    "audio-ids",
    "checking",
  );
  useEffect(() => {
    if (!details && !downloads) return;
    const ids = books.filter((book) => !book.source).map((book) => book.id);
    if (!ids.length) {
      setLocalAudio(new Set());
      return;
    }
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
  }, [books, repository, details, downloads]);
  useEffect(() => {
    const cancelReturn = () => {
      returnTarget.current = null;
    };
    const inputs = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const event of inputs)
      document.addEventListener(event, cancelReturn, {
        capture: true,
        passive: true,
      });
    return () => {
      for (const event of inputs)
        document.removeEventListener(event, cancelReturn, true);
    };
  }, [returnTarget]);
  useLayoutEffect(() => {
    if (!returnTarget.current) return;
    // A cached row can move into Continue reading when progress arrives.
    // Keep its identity until the next gesture and focus the mounted copy.
    const frame = requestAnimationFrame(() => {
      const target = returnTarget.current;
      if (!target) return;
      const button = Array.from(
        shelfElement.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-scroll-anchor]",
        ) ?? [],
      ).find((candidate) => candidate.dataset.scrollAnchor === target);
      const focused = document.activeElement;
      if (!button || focused === button) return;
      if (focused && focused !== document.body && focused.isConnected) return;
      button.focus({ preventScroll: true });
      if (document.activeElement === button)
        button.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [books, onlineOnly, returnTarget]);
  function shelfLink(destination: { bookId: string }) {
    const route = { page: "reading" as const, ...destination };
    const path = routeToPath(route);
    return {
      "data-scroll-anchor": path,
      onClick() {
        returnTarget.current = path;
        navigate(route);
      },
    };
  }
  async function load(sync = false) {
    if (loadInFlight.current) {
      if (sync) syncQueued.current = true;
      return;
    }
    loadInFlight.current = true;
    setOnlineOnly([]);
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
      if (sync) await repository.syncAll();
      let r = await repository.list(
        first ? showCached : undefined,
        first ? setOnlineOnly : undefined,
      );
      showingPreview = false;
      setBooks(latestEpisodeReadings(r.books));
      if (
        !sync &&
        !r.offline &&
        r.pending &&
        (await repository.syncAll(r.candidates))
      ) {
        r = await repository.list();
        setBooks(latestEpisodeReadings(r.books));
      }
      setOnlineOnly(r.onlineOnly ?? []);
      setServiceMissing(!!r.serviceMissing);
      setStatus(
        r.serviceMissing
          ? "Cloud sync is unavailable. Progress is saved on this device."
          : r.offline
            ? "Offline"
            : "",
      );
    } catch (e) {
      setOnlineOnly([]);
      if (showingPreview || readingAccessDenied(e)) setBooks([]);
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
    const resume = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", resume);
    return () => {
      syncQueued.current = false;
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [repository]);
  useEffect(() => {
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
  sortShelf(visible, order);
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
        {!details && (
          <small>
            {inProgress(book) && readingPercent(book) > 0
              ? readingPercent(book) + "% read"
              : shelfProgress(book)}
          </small>
        )}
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
    if (!group || !book.source) continue;
    const key = book.source.showKey;
    const series = shows.get(key);
    if (series) series.push(book);
    else shows.set(key, [book]);
  }
  const continuing: ReadingSummary[] = [];
  const continuingShows = new Set<string>();
  for (const book of order === "Recently opened"
    ? visible.filter(inProgress)
    : []) {
    if (group && book.source && continuingShows.has(book.source.showKey))
      continue;
    continuing.push(book);
    if (group && book.source) continuingShows.add(book.source.showKey);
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
            <BookCover {...book} />
          </span>
          <div className="reading-book-info">
            {bookLabel(book, title)}
            {details && inProgress(book) && book.preview && (
              <p lang={book.lang}>{book.preview}</p>
            )}
          </div>
        </button>
        {filter !== "archived" && (
          <button
            type="button"
            className="shelf-book-tools"
            aria-label="Book options"
            aria-description={title}
            onClick={() =>
              navigate({ page: "reading", bookId: book.id, bookOptions: true })
            }
          >
            <span aria-hidden="true">•••</span>
          </button>
        )}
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
    const last = episodes
      .filter(inProgress)
      .sort(
        (a, b) =>
          (b.progress.lastReadAtMs ?? 0) - (a.progress.lastReadAtMs ?? 0),
      )[0];
    return (
      <section key={key} className="reading-show-group">
        <button
          type="button"
          aria-expanded={expanded}
          className="reading-show-toggle"
          onClick={() => setExpandedShow(expanded ? undefined : key)}
        >
          <span className="library-spine">
            <BookCover {...episodes[0]} />
          </span>
          <span>
            <strong>{title}</strong>
            <small>
              {episodes.length} {episodes.length === 1 ? "episode" : "episodes"}
              {last &&
                " · Continue " + last.title + " · " + shelfProgress(last)}
            </small>
          </span>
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
  const shelfSize = group
    ? shows.size + visible.filter((book) => !book.source).length
    : visible.length;
  const onlyArchived = filter === "all" && shelf.length > 0 && !visible.length;
  const unavailable = onlineOnly.filter(
    (b) =>
      (matchesLanguage(b.lang, lang) || inProgress(b)) &&
      b.progress.archived === (filter === "archived") &&
      (filter !== "reading" || !b.progress.finished) &&
      (filter !== "finished" || b.progress.finished) &&
      (!needle || librarySearchKey(b.title + " " + b.author).includes(needle)),
  );
  const emptyShelf = onlyArchived
    ? "Your books are archived"
    : books.length
      ? "No books in this language"
      : serviceMissing
        ? "No books saved on this device"
        : "No books yet";
  const firstBook =
    !downloads &&
    !serviceMissing &&
    !error &&
    !loading &&
    !books.length &&
    !onlineOnly.length &&
    !needle &&
    filter === "all";
  const offerSample =
    !downloads &&
    !error &&
    matchesLanguage(lang, "ja") &&
    filter === "all" &&
    !needle &&
    (books.length > 0 || !loading) &&
    !books.some((book) => book.id === READING_SAMPLE_ID);
  async function addSample() {
    try {
      const sample = readingSample();
      await repository.add(sample);
      navigate({ page: "reading", bookId: sample.id });
    } catch (e) {
      setError(String(e));
    }
  }
  if (downloads)
    return (
      <Downloads
        books={books}
        repository={repository}
        local={localAudio}
        problem={error}
        loading={loading}
      />
    );
  return (
    <CoastPage
      page="shows"
      onCommand={(cmd) => {
        if (cmd === "clear:$showSearch") setQuery("");
        if (cmd === "empty-home") navigate({ page: "home" }, { replace: true });
        if (cmd === "bookOptions") openDisplay(true);
      }}
      content={
        <section ref={shelfElement} className="book-shelf" data-coast-studio="">
          {display && (
            <BookDisplay
              order={order}
              sort={sort}
              group={group}
              setGroup={setGroup}

              details={details}
              show={setDetails}
              close={() => openDisplay(false)}
            />
          )}

          {!firstBook && (
            <div className="reading-toolbar">
              <div
                className="reading-tabs"
                role="group"
                aria-label="Reading status"
              >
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
            </div>
          )}
          {continuing.length > 0 && (
            <section aria-label="Continue reading" className="reading-continue">
              <h2>Continue</h2>
              <div className="reading-continue-grid">
                {continuing.map((book) =>
                  group && book.source ? (
                    showRow(
                      book.source.showKey,
                      shows.get(book.source.showKey)!,
                    )
                  ) : (
                    <button
                      className="reading-resume-card"
                      key={book.id}
                      {...shelfLink({ bookId: book.id })}
                    >
                      <span className="library-spine">
                        <BookCover {...book} />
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
          {continuing.length > 0 && shelfSize > continuing.length && (
            <h2 className="more-books">
              More books
              <span>{shelfSize - continuing.length}</span>
            </h2>
          )}
          <div className="reading-grid">
            {visible.map((book) => {
              if (group && book.source) {
                const key = book.source.showKey;
                const episodes = shows.get(key)!;
                return episodes[0] === book && !continuingShows.has(key)
                  ? showRow(key, episodes)
                  : null;
              }
              return continuing.includes(book) ? null : bookRow(book);
            })}
          </div>
          {unavailable.length > 0 && (
            <section aria-label="Online only" className="reading-continue">
              <h2>Online only</h2>
              {unavailable.map((book) => (
                <button key={book.id} {...shelfLink({ bookId: book.id })}>
                  <strong lang={book.lang}>{book.title}</strong>
                  <Icon name="cloud" size={17} />
                </button>
              ))}
            </section>
          )}
          {firstBook ? (
            <section className="shelf-empty">
              <div className="book-landscape" />
              <h2>Your first book</h2>
              <p>Add a text, an audiobook, or a recording with a transcript.</p>
              <button onClick={() => setAdding(true)}>
                {allowBookImport ? "Add your first book" : "＋ Add a book"}
              </button>
              {offerSample && (
                <button onClick={addSample}>
                  <Icon name="book" size={18} /> Read a Soak story
                </button>
              )}
              <button
                onClick={() => navigate({ page: "settings", drive: true })}
              >
                Connect Drive <Icon name="cloud" size={16} />
              </button>
            </section>
          ) : (
            !visible.length &&
            !unavailable.length &&
            !continuing.length &&
            !loading &&
            !error && (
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
                {allowBookImport &&
                  !needle &&
                  filter === "all" &&
                  !books.length && (
                    <p>Add a text, an audiobook, or an aligned transcript.</p>
                  )}
                {needle ? null : onlyArchived ? (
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
            )
          )}
          {offerSample && !firstBook && (
            <button className="reading-sample" onClick={addSample}>
              Read an original Soak short story
            </button>
          )}
          {(allowBookImport || firstBook) && adding && (
            <ReadingImport
              lang={lang}
              repository={repository}
              onClose={() => setAdding(false)}
              onAdded={(bookId) => navigate({ page: "reading", bookId })}
            />
          )}
        </section>
      }
    >
      <Shows
        books
        empty={firstBook}
        details={display}
        data={{ shows: [] }}
        query={query}
        onQuery={setQuery}
      />
    </CoastPage>
  );
}
