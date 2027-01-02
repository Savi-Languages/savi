import type { ReactNode } from "react";
import { readingPercent, type ReadingSummary } from "../../lib/reading";
import BookCover from "../BookCover";
import Icon from "../Icon";
import { localTitle, seriesName } from "./readingCaption";
import { inProgress, shelfProgress } from "./useReadingLibraryState";

export function ShelfMeter({ book }: { book: ReadingSummary }) {
  const value = readingPercent(book);
  return value > 0 && value < 100 ? (
    <span className="shelf-meter" aria-hidden="true">
      <span style={{ width: value + "%" }} />
    </span>
  ) : null;
}

export function ShelfSeries({
  episodes,
  expanded,
  toggle,
  renderBook,
}: {
  episodes: ReadingSummary[];
  expanded: boolean;
  toggle: () => void;
  renderBook: (book: ReadingSummary, title: string) => ReactNode;
}) {
  const last = episodes
    .filter(inProgress)
    .sort(
      (a, b) => (b.progress.lastReadAtMs ?? 0) - (a.progress.lastReadAtMs ?? 0),
    )[0];
  const first = last ?? episodes[0];
  const title = seriesName(first);
  const part = last && localTitle(last, title);
  const count =
    episodes.length === 1 ? "1 episode" : episodes.length + " episodes";
  return (
    <section className="reading-show-group">
      <button
        type="button"
        aria-expanded={expanded}
        className="reading-show-toggle"
        onClick={toggle}
      >
        <span className="library-spine">
          <BookCover jacket {...first} />
        </span>
        <span className="reading-book-info">
          <strong lang={first.lang}>{title}</strong>
          <small>
            {part && part !== title
              ? (episodes.length === 1 ? "" : count + " · ") + part
              : count}
          </small>
          {last && (
            <>
              <small className="shelf-position">{shelfProgress(last)}</small>
              <ShelfMeter book={last} />
            </>
          )}
        </span>
        <Icon name="forward" size={18} />
      </button>
      {expanded && (
        <div className="shelf-parts">
          {[...episodes]
            .sort((a, b) =>
              a.title.localeCompare(b.title, undefined, { numeric: true }),
            )
            .map((book) => renderBook(book, localTitle(book, title)))}
        </div>
      )}
    </section>
  );
}
