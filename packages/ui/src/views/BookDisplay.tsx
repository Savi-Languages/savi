import type { ReadingSummary } from "../lib/reading";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import "../coast/book-display.css";
const orders = ["Recently opened", "Title", "Level", "Progress"] as const;
export type Order = (typeof orders)[number];
function level(book: ReadingSummary) {
  const match = /\b(?:N[1-5]|[ABC][12])\b/i
    .exec(book.title + " " + book.author)?.[0]
    .toUpperCase();
  return match
    ? [
        "N5",
        "A1",
        "N4",
        "A2",
        "N3",
        "B1",
        "N2",
        "B2",
        "N1",
        "C1",
        "C2",
      ].indexOf(match)
    : 99;
}
function progress(book: ReadingSummary) {
  if (book.progress.finished) return 1;
  return Math.max(
    book.progress.sentence / Math.max(1, book.sentenceCount),
    book.durationMs ? book.progress.audioMs / book.durationMs : 0,
  );
}
export function sortShelf(books: ReadingSummary[], order: Order) {
  const title = (a: ReadingSummary, b: ReadingSummary) =>
    a.title.localeCompare(b.title, undefined, { numeric: true }) ||
    a.id.localeCompare(b.id);
  return books.sort((a, b) => {
    if (order === "Title") return title(a, b);
    if (order === "Level") return level(a) - level(b) || title(a, b);
    if (order === "Progress")
      return (
        Number(b.progress.finished) - Number(a.progress.finished) ||
        progress(b) - progress(a) ||
        title(a, b)
      );
    return (
      (b.progress.lastReadAtMs ?? 0) - (a.progress.lastReadAtMs ?? 0) ||
      title(a, b)
    );
  });
}
export default function BookDisplay({
  order,
  sort,
  group,
  setGroup,
  details,
  show,
  close,
}: {
  order: Order;
  sort(value: Order): void;
  group: boolean;
  setGroup(value: boolean): void;
  details: boolean;
  show(v: boolean): void;
  close(): void;
}) {
  return (
    <ReadingDialog
      sheet
      title="Book display"
      onClose={close}
      footer={
        <button className="coast-sheet-done" onClick={close}>
          <Icon name="check" /> Done
        </button>
      }
    >
      <div className="book-display">
        <fieldset>
          <legend>Sort by</legend>
          {orders.map((name) => (
            <label key={name}>
              {name}
              <input
                type="radio"
                name="book-order"
                checked={order === name}
                onChange={() => sort(name)}
              />
            </label>
          ))}
        </fieldset>
        {order === "Level" && (
          <p>
            Uses JLPT or CEFR labels in titles and author credits. Unlabelled
            books appear last.
          </p>
        )}
        <h3>Display</h3>
        <button
          role="switch"
          aria-label="Group by series"
          aria-checked={group}
          onClick={() => setGroup(!group)}
        >
          <span>
            Group by series
            <small>Keep episodes from each show together.</small>
          </span>
          <i />
        </button>

        <button
          role="switch"
          aria-label="Show details"
          aria-checked={details}
          onClick={() => show(!details)}
        >
          <span>
            Show details
            <small>See audio availability and your last passage.</small>
          </span>
          <i />
        </button>
      </div>
    </ReadingDialog>
  );
}
