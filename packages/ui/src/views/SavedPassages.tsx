import SavedSourceActions from "./SavedSourceActions";
import { exactSavedLine, savedPassages } from "../lib/savedSources";
import type { ReadingDocument } from "../lib/reading";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import { isSaved } from "../lib/watchReview";
import { studyProgress } from "../lib/studyProgress";
import Picker from "./Picker";
import LoadMore from "./LoadMore";
import LoadingLabel from "./LoadingLabel";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import EncounterHistory from "./EncounterHistory";
import { useState, useEffect, useMemo } from "react";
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
  const repo = useMemo(() => new ReadingRepository(), []);
  const [docs, update] = useState(new Map<string, ReadingDocument>());
  const [issue, report] = useState("");
  const [limit, more] = useState(24);
  useEffect(() => {
    let active = true;
    async function read() {
      const map = new Map<string, ReadingDocument>();
      for (const book of books ?? []) {
        if (!active) return;
        if (
          !matchesLanguage(book.lang, lang) ||
          !book.progress.bookmarks.length
        )
          continue;
        const doc = await repo.cachedDocument(book.id);
        if (doc) map.set(doc.id, doc);
      }
      if (active) update(map);
    }
    void read().catch(() => {
      if (active) report("Some saved lines are unavailable.");
    });
    return () => {
      active = false;
    };
  }, [books, repo, lang]);
  if (error && !books)
    return (
      <p role="alert">Couldn’t load saved passages. Reopen Saved to retry.</p>
    );
  if (!books)
    return (
      <p role="status">
        <LoadingLabel>Loading saved passages…</LoadingLabel>
      </p>
    );
  const saved = savedPassages(
    books.filter((book) => matchesLanguage(book.lang, lang)),
    docs,
    query,
  );
  async function open(row: (typeof saved)[number]) {
    report("");
    try {
      const doc =
        (await repo.cachedDocument(row.id)) ??
        (await repo.open(row.id)).record.document;
      if (repo.scope !== readingAccountScope() || doc.id !== row.id) return;
      const text = row.line?.text ?? doc.sentences[row.index]?.text;
      navigate(exactSavedLine(doc, row.index, text, false));
    } catch {
      report("Source unavailable. Reconnect or restore it and retry.");
    }
  }
  return (
    <section className="coast-saved" aria-label="Saved passages">
      <h2>Saved passages</h2>
      {!saved.length && <p>Save a passage in the reader to find it here.</p>}
      {issue && <p role="alert">{issue}</p>}
      {saved.slice(0, limit).map((row) => (
        <button
          type="button"
          key={row.id + ":" + row.index}
          onClick={() => void open(row)}
        >
          <strong lang={row.lang}>{row.line?.text || row.title}</strong>
          <span>
            {row.line ? row.title + " · " : ""}
            {row.label}
          </span>
        </button>
      ))}
      {saved.length > limit && (
        <LoadMore count={limit} load={() => more(limit + 24)} />
      )}
      <button
        type="button"
        onClick={() => navigate({ page: "review", section: "episodes" })}
      >
        Review saved words by episode
      </button>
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
  return <SavedLibrary key={readingAccountScope() + lang} lang={lang} />;
}
function SavedLibrary({ lang }: { lang: string }) {
  const [tab, setTab] = useState<(typeof sections)[number]>("Words");
  const [limit, setLimit] = useState(24);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => setLimit(24), [q, filter, tab]);
  const [selected, setSelected] = useState<WatchReviewItem>();
  const { items, failed, setRetry, remove } = useSavedItems(lang, true);
  const query = q.trim().toLocaleLowerCase();
  const rows = items?.filter(
    (i) =>
      category(i) === tab &&
      (!filter || (filter === "bookmark" ? isSaved(i) : i.state === filter)) &&
      [i.focus, i.lineText, i.meaning, i.show, i.episodeTitle]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query),
  );
  return (
    <section className="saved-library" data-coast-studio="">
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
                {rows.length} {tab.toLowerCase()}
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
          {rows.slice(0, limit).map((item) => (
            <button
              key={item.id}
              className="saved-entry"
              onClick={() => setSelected(item)}
            >
              <span>
                <strong lang={lang}>{item.focus || item.lineText}</strong>
                <small>{item.meaning || item.episodeTitle}</small>
              </span>
              <Glyph name="Bookmark" />
            </button>
          ))}
          {rows.length > limit && (
            <LoadMore count={limit} load={() => setLimit(limit + 24)} />
          )}
        </>
      )}
      {selected && (
        <SavedDetail
          lang={lang}
          items={items}
          selected={selected}
          remove={async (item) => {
            await remove(item);
            setSelected((current) =>
              current === selected ? undefined : current,
            );
          }}
          onClose={() => setSelected(undefined)}
        />
      )}
    </section>
  );
}

export function useSavedItems(lang: string, savedOnly = false) {
  const [items, setItems] = usePageSnapshot<WatchReviewItem[] | undefined>(
    (savedOnly ? "bookmarks:" : "saved:") + lang,
    undefined,
  );
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setFailed(false);
    void watchReviewRequest<{ items: WatchReviewItem[] }>(
      savedOnly ? "?saved=true" : "",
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
                  (savedOnly
                    ? isSaved(i)
                    : isSaved(i) || (!i.dismissed && i.state === "scheduled")),
              )
              .sort((a, b) => b.createdAtMs - a.createdAtMs),
          );
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [lang, retry, savedOnly]);
  async function remove(item: WatchReviewItem) {
    await studyProgress().write(item, "remove_bookmark");
    setItems(items?.filter((i) => i.id !== item.id));
    setRetry((v) => v + 1);
  }
  return { items, failed, retry, setRetry, remove };
}
export function SavedDetail({
  items,
  selected,
  lang,
  onClose,
  openRoute = navigate,
  remove,
}: {
  openRoute?: typeof navigate;
  remove?: (item: WatchReviewItem) => Promise<void>;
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
        remove={remove}
        openRoute={openRoute}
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
      <div className="encounter">
        <article>
          <SavedSourceActions
            item={selected}
            close={onClose}
            openRoute={openRoute}
            remove={remove ? () => remove(selected) : undefined}
          />
        </article>
      </div>
      {selected.focus && (
        <ReviewCardDetails display={readCardDisplay()} item={selected} />
      )}
      <button
        className="reading-primary"
        onClick={() => openRoute({ page: "review", section: "episodes" })}
      >
        Review by episode
      </button>
    </ReadingDialog>
  );
}
