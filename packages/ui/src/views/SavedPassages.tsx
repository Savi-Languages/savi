import Icon from "./Icon";
import Picker from "./Picker";
import LoadMore from "./LoadMore";
import LoadingLabel from "./LoadingLabel";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import EncounterHistory from "./EncounterHistory";
import { useState, useEffect } from "react";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
import { Glyph } from "../coast/studio/Glyph";
import ReadingDialog from "./ReadingDialog";
import ReviewCardDetails from "./ReviewCardDetails";
import { readCardDisplay } from "../lib/reviewCard";
import { useAppLang } from "../lib/appLang";
import { matchesLanguage } from "../lib/languageTag";
import { navigate } from "../lib/navigation";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import "../coast/home.css";

function Passages({ query }: { query: string }) {
  const lang = useAppLang();
  const { books, error } = useReadingSummaries();
  if (error)
    return (
      <p role="alert">Couldn’t load saved passages. Reopen Saved to retry.</p>
    );
  if (!books)
    return (
      <p role="status">
        <LoadingLabel>Loading saved passages…</LoadingLabel>
      </p>
    );
  const saved = books.filter(
    (book) =>
      matchesLanguage(book.lang, lang) &&
      book.progress.bookmarks.length > 0 &&
      book.title.toLocaleLowerCase().includes(query),
  );
  return (
    <section className="coast-saved" aria-label="Saved passages">
      <h2>Saved passages</h2>
      {!saved.length && (
        <p>
          {query
            ? "No matching titles."
            : "Save a passage in the reader to find it here."}
        </p>
      )}
      {saved.map((book) => {
        const count = book.progress.bookmarks.length;
        return (
          <button
            key={book.id}
            type="button"
            onClick={() => navigate({ page: "reading", bookId: book.id })}
          >
            <span className="saved-mark">
              <Icon name="book" size={19} />
            </span>
            <strong lang={book.lang}>{book.title}</strong>
            <span>
              {count} {count === 1 ? "saved passage" : "saved passages"}
            </span>
          </button>
        );
      })}
    </section>
  );
}

const sections = ["Words", "Phrases", "Passages", "Moments"] as const;
function category(item: WatchReviewItem) {
  if (!item.focus.trim())
    return item.episodeId.startsWith("reading:") ? "Passages" : "Moments";
  return item.reason === "Saved phrase" || /\s/u.test(item.focus.trim())
    ? "Phrases"
    : "Words";
}
export default function SavedPassages() {
  const lang = useAppLang();
  return <SavedLibrary key={lang} lang={lang} />;
}
function SavedLibrary({ lang }: { lang: string }) {
  const [tab, setTab] = useState<(typeof sections)[number]>("Words");
  const [limit, setLimit] = useState(24);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => setLimit(24), [q, filter, tab]);
  const [selected, setSelected] = useState<WatchReviewItem>();
  const { items, failed, setRetry } = useSavedItems(lang);
  const query = q.trim().toLocaleLowerCase();
  const rows = items?.filter(
    (i) =>
      category(i) === tab &&
      (!filter || i.state === filter) &&
      [i.focus, i.lineText, i.meaning, i.episodeTitle]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query),
  );
  return (
    <section className="saved-library" data-coast-studio="">
      <label>
        <Glyph name="Search" />
        <input
          aria-label="Search words or titles"
          placeholder="Search words or titles"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      <div role="group" aria-label="Saved items">
        {sections.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              setFilter("");
              setQ("");
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Passages" && <Passages query={query} />}
      {failed ? (
        <p role="alert">
          Couldn’t load saved items.{" "}
          <button onClick={() => setRetry((v) => v + 1)}>Retry</button>
        </p>
      ) : !rows ? (
        <p role="status">
          <LoadingLabel>Loading saved items…</LoadingLabel>
        </p>
      ) : (
        <>
          {tab !== "Passages" && (
            <div className="saved-count">
              <span>
                {rows.length.toLocaleString()}{" "}
                {(rows.length === 1 ? tab.slice(0, -1) : tab).toLowerCase()}
              </span>
              <Picker
                label="Saved status"
                value={filter}
                change={setFilter}
                items={[
                  ["", "All statuses"],
                  ["bookmark", "Saved"],
                  ["scheduled", "Learning"],
                ]}
              />
            </div>
          )}
          {!rows.length && tab !== "Passages" && (
            <p role="status">
              {query || filter
                ? "No matching items."
                : "Save a word or a line while reading or listening."}
            </p>
          )}
          {tab === "Passages" && rows.length > 0 && (
            <h2 className="saved-lines">Saved lines</h2>
          )}
          {rows.slice(0, limit).map((item) => (
            <button
              key={item.id}
              className="saved-entry"
              data-kind={tab}
              onClick={() => setSelected(item)}
            >
              <span>
                <strong lang={lang}>{item.focus || item.lineText}</strong>
                <small>{item.meaning || item.episodeTitle}</small>
              </span>
              <span className="saved-mark">
                <Glyph name="Bookmark" />
              </span>
            </button>
          ))}
          {rows.length > limit && (
            <LoadMore count={limit} load={() => setLimit(limit + 24)} />
          )}
        </>
      )}
      {tab === "Passages" && (
        <button
          type="button"
          className="saved-review"
          onClick={() => navigate({ page: "review", section: "episodes" })}
        >
          Review saved words by episode
        </button>
      )}
      {selected && (
        <SavedDetail
          lang={lang}
          items={items}
          selected={selected}
          onClose={() => setSelected(undefined)}
        />
      )}
    </section>
  );
}

export function useSavedItems(lang: string) {
  const [items, setItems] = usePageSnapshot<WatchReviewItem[] | undefined>(
    "saved:" + lang,
    undefined,
  );
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setFailed(false);
    void watchReviewRequest<{ items: WatchReviewItem[] }>(
      "",
      "GET",
      undefined,
      request.signal,
    )
      .then((data) => {
        if (!request.signal.aborted)
          setItems(
            data.items
              .filter(
                (i) =>
                  matchesLanguage(i.lang, lang) &&
                  !i.dismissed &&
                  (i.kind === "bookmark" ||
                    i.state === "bookmark" ||
                    i.state === "scheduled"),
              )
              .sort((a, b) => b.createdAtMs - a.createdAtMs),
          );
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [lang, retry]);
  return { items, failed, retry, setRetry };
}
export function SavedDetail({
  items,
  selected,
  lang,
  onClose,
}: {
  items?: WatchReviewItem[];
  selected: WatchReviewItem;
  lang: string;
  onClose: () => void;
}) {
  const [history, showHistory] = useState(true);
  if (selected.focus && history)
    return (
      <EncounterHistory
        selected={selected}
        lang={lang}
        items={items ?? [selected]}
        close={onClose}
        details={() => showHistory(false)}
      />
    );
  return (
    <ReadingDialog
      title={selected.focus || selected.episodeTitle}
      onClose={onClose}
      sheet
    >
      <p lang={lang}>{selected.lineText}</p>
      {selected.focus && (
        <ReviewCardDetails display={readCardDisplay()} item={selected} />
      )}
      <button
        className="reading-primary"
        onClick={() => navigate({ page: "review", section: "episodes" })}
      >
        Review by episode
      </button>
    </ReadingDialog>
  );
}
