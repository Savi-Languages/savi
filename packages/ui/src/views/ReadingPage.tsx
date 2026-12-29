import { TitleAndDescription } from "./TitleAndDescription";
import BookCover from "./BookCover";
import { readingPercent, type ReadingSummary } from "../lib/reading";
import Downloads from "./Downloads";
import BookDisplay from "./BookDisplay";
import { sortShelf } from "./BookDisplay";
import ReadingImport from "./ReadingImport";
import LoadingLabel from "./LoadingLabel";
import { useState } from "react";
import { langName, useAppLang } from "../lib/appLang";
import { matchesLanguage } from "../lib/languageTag";
import { librarySearchKey } from "../lib/librarySearch";
import { navigate } from "../lib/navigation";
import CoastPage from "./CoastPage";
import { Shows } from "./studio/Shows";
import Icon from "./Icon";
import ReadingAudioStatus from "./ReadingAudioStatus";
import { READING_SAMPLE_ID } from "../lib/readingSample";
import { useReadingLibrary } from "./library/useReadingLibrary";
import { useReadingShelfFocus } from "./library/useReadingShelfFocus";
import {
  useReadingLibraryState,
  inProgress,
  shelfProgress,
} from "./library/useReadingLibraryState";
import "../reading.css";
import "../coast/shelves.css";
import "../coast/book-details.css";
export {
  inProgress,
  shelfProgress,
  useReadingLibraryState,
} from "./library/useReadingLibraryState";

export default function ReadingPage({
  // The full shell also exposes import through the library toolbar.
  downloads = false,
  allowBookImport = false,
  group,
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
  const lang = useAppLang();
  const [adding, setAdding] = useState(false);
  const {
    repository,
    books,
    onlineOnly,
    error,
    loading,
    serviceMissing,
    status,
    localAudio,
    load,
    restore,
    addSample,
  } = useReadingLibrary({ details, downloads });
  const { shelfElement, shelfLink } = useReadingShelfFocus(
    returnTarget,
    books,
    onlineOnly,
  );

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
            onClick={() => void restore(book.id)}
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
          <TitleAndDescription
            title={title}
            description={
              <>
                {episodes.length}{" "}
                {episodes.length === 1 ? "episode" : "episodes"}
                {last &&
                  " · Continue " + last.title + " · " + shelfProgress(last)}
              </>
            }
          />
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
  const shelfSize = shows.size + visible.filter((book) => !book.source).length;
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
  const openSample = () =>
    void addSample((bookId) => navigate({ page: "reading", bookId }));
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
            {[...shows]
              .filter(([key]) => !continuingShows.has(key))
              .map(([key, episodes]) => showRow(key, episodes))}
            {visible
              .filter(
                (book) =>
                  (!group || !book.source) &&
                  !continuing.some((c) => c.id === book.id),
              )
              .map((book) => bookRow(book))}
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
                <button onClick={openSample}>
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
            <button className="reading-sample" onClick={openSample}>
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
