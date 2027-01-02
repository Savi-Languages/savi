import { TitleAndDescription } from "./TitleAndDescription";
import VocabularyNote from "./VocabularyNote";
import Picker from "./Picker";
import LoadMore from "./LoadMore";
import { speak } from "../lib/speech";
import WordRecall from "./WordRecall";
import Icon from "./Icon";
import LoadingLabel from "./LoadingLabel";
// The browsable word list (SV-22) — a drill-down of the Words charts.
//
// Deliberately NOT the pre-renovation word page, which rendered every lemma the
// user had ever met in one column and got slower every week. Search, sort,
// filter and paging all happen in the cloud (`GET /v2/words/{lang}/list`); this
// view holds one page at a time and appends the next when the reader nears the
// bottom. The first paint costs 20 rows regardless of vocabulary size.

import { useCallback, useEffect, useRef, useState } from "react";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { useAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
import type { Bucket, WordListRow, WordListSort } from "../lib/types";
import FaultNotice from "./FaultNotice";
import WordEstimates from "./WordEstimates";

/** Rows per request. Small enough that the first page paints immediately,
 *  large enough that a fast scroller doesn't outrun the loader. */
const PAGE = 20;

const SORTS: Array<[WordListSort, string]> = [
  ["urgent", "Most urgent"],
  ["proficiency", "Weakest"],
  ["recent", "Recently met"],
  ["exposures", "Most met"],
  ["alpha", "A–Z"],
];

const BUCKETS: Array<[Bucket | "all", string]> = [
  ["all", "All"],
  ["new", "Seen once"],
  ["word_box", "Learning"],
  ["known", "Known"],
];

export default function WordList({
  initialBucket,
}: { initialBucket?: Bucket } = {}) {
  const lang = useAppLang();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<WordListSort>("urgent");
  const [bucket, setBucket] = useState<Bucket | "all">(initialBucket ?? "all");

  const [rows, setRows] = useState<WordListRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [appending, setAppending] = useState(false);
  const [appendFailed, setAppendFailed] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const pendingPage = useRef(false);
  const [error, setError] = useState<SaviError | null>(null);

  // Typing must not fire a request per keystroke; 250 ms is below the pause
  // that reads as lag and above a fast typist's inter-key interval.
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  // A request counter, not a boolean: an in-flight first page for the OLD
  // filters must not overwrite the new one's results when it lands late.
  const generation = useRef(0);

  useEffect(() => {
    const gen = ++generation.current;
    setLoading(true);
    setNextOffset(null);
    pendingPage.current = false;
    setAppendFailed(false);
    setAppending(false);
    setError(null);
    api
      .wordsList(lang, {
        q: debounced || undefined,
        bucket: bucket === "all" ? undefined : bucket,
        sort,
        limit: PAGE,
        offset: 0,
      })
      .then((r) => {
        if (gen !== generation.current) return;
        setRows(r.words);
        setTotal(r.total);
        setNextOffset(
          r.words.length > 0 && r.words.length < r.total
            ? r.words.length
            : null,
        );
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (gen !== generation.current) return;
        setError(
          toSaviError(e, {
            component: "ui.wordList",
            code: "words_unloadable",
          }),
        );
        setLoading(false);
      });
    return () => {
      generation.current++;
    };
  }, [lang, debounced, sort, bucket, revision]);

  const loadMore = useCallback(() => {
    if (loading || pendingPage.current || nextOffset === null) return;
    const gen = generation.current;
    const offset = nextOffset;
    pendingPage.current = true;
    setAppending(true);
    setAppendFailed(false);
    api
      .wordsList(lang, {
        q: debounced || undefined,
        bucket: bucket === "all" ? undefined : bucket,
        sort,
        limit: PAGE,
        offset,
      })
      .then((r) => {
        if (gen !== generation.current) return;
        // Server-side paging is stable (every sort falls back to the lemma),
        // but appending blind would still duplicate if a page raced; keying by
        // lemma makes that impossible rather than unlikely.
        setRows((prev) => {
          const seen = new Set(prev.map((w) => w.lemma));
          return [...prev, ...r.words.filter((w) => !seen.has(w.lemma))];
        });
        setTotal(r.total);
        const next = offset + r.words.length;
        setNextOffset(r.words.length > 0 && next < r.total ? next : null);
      })
      .catch(() => {
        if (gen === generation.current) setAppendFailed(true);
      })
      .finally(() => {
        if (gen !== generation.current) return;
        pendingPage.current = false;
        setAppending(false);
      });
  }, [lang, debounced, sort, bucket, loading, nextOffset]);

  // The sentinel sits below the last row; seeing it means the reader is near
  // the bottom. `rootMargin` starts the fetch a screen early, so the next page
  // is usually there before they arrive.
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || appendFailed || typeof IntersectionObserver === "undefined")
      return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore();
      },
      { rootMargin: "400px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, appendFailed]);

  return (
    <div className="flex flex-col gap-4">
      <label className="words-query">
        <Icon name="search" size={18} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search words"
          aria-label="Search words"
        />
      </label>
      <div className="words-controls">
        <Picker
          label="Word status"
          value={bucket}
          items={BUCKETS.map(
            ([id, label]) =>
              [id, id === "all" ? "All statuses" : label] as const,
          )}
          change={setBucket}
        />
        <Picker
          label="Sort words"
          value={sort}
          items={SORTS}
          change={setSort}
        />
      </div>
      {!loading && !error && (
        <div className="words-count">
          <h2 aria-live="polite">
            {total.toLocaleString()} {total === 1 ? "word" : "words"}
          </h2>
          {total > 0 && <span>Recall</span>}
        </div>
      )}

      {error ? (
        <VocabularyNote>
          <FaultNotice fault={error} />
          <button
            className="min-h-12 text-accent"
            onClick={() => setRevision((n) => n + 1)}
          >
            Retry
          </button>
        </VocabularyNote>
      ) : loading ? (
        <VocabularyNote>
          <LoadingLabel>Loading…</LoadingLabel>
        </VocabularyNote>
      ) : rows.length === 0 ? (
        <VocabularyNote>
          {debounced
            ? `Nothing matches "${debounced}".`
            : bucket === "all"
              ? "No words tracked yet for this language."
              : "No words in this group yet."}
        </VocabularyNote>
      ) : (
        <ul>
          {rows.map((w) => (
            <WordRow key={w.lemma} word={w} />
          ))}
        </ul>
      )}

      {/* Always mounted while more exists, so the observer has something to
          watch the moment the first page paints. */}
      {nextOffset !== null && !error && (
        <div ref={sentinel} className="py-2 text-center text-sm text-muted">
          {appendFailed && <p role="status">Couldn’t load more words.</p>}
          <LoadMore
            count={rows.length}
            busy={appending}
            failed={appendFailed}
            load={loadMore}
          />
        </div>
      )}
    </div>
  );
}

const BUCKET_LABEL: Record<Bucket, string> = {
  known: "Known",
  word_box: "Learning",
  new: "Seen once",
};

function WordRow({ word }: { word: WordListRow }) {
  const [open, setOpen] = useState(false);
  const lang = useAppLang();
  const label = BUCKET_LABEL[word.bucket];
  const percent = Math.round(
    Math.min(1, Math.max(0, word.retrievability ?? word.proficiency)) * 100,
  );
  return (
    <li>
      <button className="word-line" onClick={() => setOpen(true)}>
        <TitleAndDescription
          title={<span lang={lang}>{word.lemma}</span>}
          description={
            <>
              {label} · {word.exposures}{" "}
              {word.exposures === 1 ? "encounter" : "encounters"}
            </>
          }
        />
        <span aria-label={"Estimated recall " + percent + "%"}>
          {percent}%
          <i>
            <span style={{ width: percent + "%" }} />
          </i>
        </span>
      </button>
      {open && (
        <WordRecall
          word={word}
          status={label}
          percent={percent}
          lang={lang}
          due={dueLabel(word)}
          last={relativeDay(word.lastSeenMs)}
          play={(reading) => speak(reading, lang, {})}
          close={() => setOpen(false)}
        >
          {lang === "ja" && <WordEstimates word={word} />}
        </WordRecall>
      )}
    </li>
  );
}

/** "due now" / "in 3d" / "not in review". Urgency itself is a model-internal
 *  quantity with no unit a reader can interpret, so the list shows the DUE
 *  date it implies and sorts by the urgency underneath.
 *
 *  `now` is injected for tests — vitest runs in node with no DOM, so the pure
 *  formatters are where this view is actually testable. */
export function dueLabel(
  word: Pick<WordListRow, "dueAtMs">,
  now = Date.now(),
): string {
  if (word.dueAtMs === null) return "not in review";
  const delta = word.dueAtMs - now;
  if (delta <= 0) return "due now";
  const days = Math.round(delta / 86_400_000);
  if (days < 1) return "due today";
  if (days === 1) return "due tomorrow";
  if (days < 30) return `due in ${days}d`;
  const months = Math.round(days / 30);
  return `due in ${months}mo`;
}

export function relativeDay(ms: number, now = Date.now()): string {
  if (!ms) return "—";
  const days = Math.floor((now - ms) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.round(days / 30)}mo ago`;
  return `${Math.round(days / 365)}y ago`;
}
