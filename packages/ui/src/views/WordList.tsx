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

export default function WordList() {
  const lang = useAppLang();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<WordListSort>("urgent");
  const [bucket, setBucket] = useState<Bucket | "all">("all");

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
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search words"
          aria-label="Search words"
          className={
            "min-h-12 min-w-36 flex-1 rounded-[10px] border border-border " +
            "bg-surface px-3 text-base text-text placeholder:text-muted " +
            "focus:border-accent focus:outline-none"
          }
        />
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as WordListSort)}
          aria-label="Sort words"
          className={
            "min-h-12 rounded-[10px] border border-border bg-surface px-2 " +
            "text-base text-text focus:border-accent focus:outline-none"
          }
        >
          {SORTS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {BUCKETS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setBucket(id)}
            aria-pressed={bucket === id}
            className={
              "min-h-12 rounded-full border px-3 text-sm transition-colors " +
              (bucket === id
                ? "border-accent bg-accent-dim text-text"
                : "border-border text-muted hover:text-text")
            }
          >
            {label}
          </button>
        ))}
        <span className="ml-auto text-sm tabular-nums text-muted">
          {!loading &&
            !error &&
            `${total.toLocaleString()} ${total === 1 ? "word" : "words"}`}
        </span>
      </div>

      {error ? (
        <Note>
          <FaultNotice fault={error} />
          <button
            className="min-h-12 text-accent"
            onClick={() => setRevision((n) => n + 1)}
          >
            Retry
          </button>
        </Note>
      ) : loading ? (
        <Note>
          <LoadingLabel>Loading…</LoadingLabel>
        </Note>
      ) : rows.length === 0 ? (
        <Note>
          {debounced
            ? `Nothing matches "${debounced}".`
            : bucket === "all"
              ? "No words tracked yet for this language."
              : "No words in this group yet."}
        </Note>
      ) : (
        <ul
          className={
            "flex flex-col divide-y divide-border overflow-hidden " +
            "rounded-card " +
            "border border-border"
          }
        >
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
          <button
            type="button"
            className="min-h-12 text-accent"
            onClick={loadMore}
            disabled={appending}
          >
            {appending ? (
              <LoadingLabel>Loading more…</LoadingLabel>
            ) : appendFailed ? (
              "Retry"
            ) : (
              "Load more"
            )}
          </button>
        </div>
      )}
    </div>
  );
}

const BUCKET_STYLE: Record<Bucket, [string, string]> = {
  known: ["Known", "bg-word-known/20 text-word-known"],
  word_box: ["Learning", "bg-word-learning/20 text-word-learning"],
  new: ["Seen once", "bg-word-seen/25 text-word-seen"],
};

function WordRow({ word }: { word: WordListRow }) {
  const [open, setOpen] = useState(false);
  const lang = useAppLang();
  const [label, tone] = BUCKET_STYLE[word.bucket];
  const overdue = word.dueAtMs !== null && word.dueAtMs <= Date.now();
  return (
    <li className="bg-surface">
      <details
        className="word-row"
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary>
          <span className="min-w-0">
            <strong className="block break-words text-base">
              {word.lemma}
            </strong>
            <span
              className={
                `shrink-0 rounded-full px-1.5 py-0.5 text-[11px] ` + `${tone}`
              }
            >
              {label}
            </span>
          </span>
          <ProficiencyMeter value={word.retrievability ?? word.proficiency} />
        </summary>
        <div className="word-row-details">
          {open && lang === "ja" && <WordEstimates word={word} />}
          {/* Every figure carries its own noun. The first cut read
            "41 times · 2d ago · due now" — three bare quantities the reader
            has to guess the meaning of, and "2d ago due now" in particular
            looks like one self-contradicting phrase. */}
          <div
            className={
              "mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted"
            }
          >
            <span>
              met{" "}
              <span className={"tabular-nums text-text/80"}>
                {word.exposures}×
              </span>{" "}
              over{" "}
              <span className="tabular-nums text-text/80">
                {word.exposureDays}
              </span>{" "}
              day
              {word.exposureDays === 1 ? "" : "s"}
            </span>
            <span>last seen {relativeDay(word.lastSeenMs)}</span>
            <span className={overdue ? "text-flag" : undefined}>
              {dueLabel(word)}
            </span>
          </div>
          {/* Stability determines the 21-day threshold for known words. */}
          {word.stability !== null && (
            <div
              className={
                "mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted"
              }
            >
              <Figure
                label="holds"
                value={formatDays(word.stability)}
                title={`\
Stability: predicted recall reaches 90% in roughly ${formatDays(
                  word.stability,
                )}. Savi counts a word as known at 21d — Anki's mature line.`}
              />
              {word.difficulty !== null && (
                <Figure
                  label="difficulty"
                  value={`${word.difficulty.toFixed(1)}/10`}
                  title={
                    "How much work each review buys for this word. Intrinsic " +
                    "to the item and your history with it. It " +
                    "doesn't decay while you're away."
                  }
                />
              )}
              {word.urgency !== null && (
                <Figure
                  label="urgency"
                  value={word.urgency.toFixed(2)}
                  title={
                    "How much more this word gains from being reviewed NOW " +
                    "rather than whenever it would come up on its own. " +
                    "Only the ordering is meaningful. It is the " +
                    "order the flashcard queue uses."
                  }
                />
              )}
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

/** One labelled figure — the label is the point; a bare number in a row of
 *  numbers is noise. */
function Figure({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title: string;
}) {
  return (
    <span
      title={title}
      className={
        "cursor-help decoration-dotted underline-offset-2 hover:underline"
      }
    >
      {label} <span className="tabular-nums text-text/80">{value}</span>
    </span>
  );
}

/** Stability reads as a duration, not a float: "holds 34d" beats "34.2". */
function formatDays(days: number): string {
  if (days < 1) return `${Math.round(days * 24)}h`;
  if (days < 60) return `${Math.round(days)}d`;
  if (days < 730) return `${Math.round(days / 30)}mo`;
  return `${Math.round(days / 365)}y`;
}

/** Proficiency as a bar plus its number. The bar alone is unreadable at these
 *  widths once several rows sit near the top of the range, and the number IS
 *  interpretable here: FSRS retrievability is a calibrated probability of
 *  recalling the word right now, not an invented score. */
function ProficiencyMeter({ value }: { value: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span
      className="flex w-24 shrink-0 flex-col items-end gap-1"
      title={`${pct}% chance you'd recall this right now`}
    >
      {/* "recall 61%" rather than a naked bar: the bar alone says nothing about
          what is being measured, and this one is a specific claim — the
          scheduler's probability that you'd retrieve the word right now. */}
      <span
        className={
          "cursor-help text-xs text-muted decoration-dotted " +
          "underline-offset-2 hover:underline"
        }
        title={
          `Retrievability: a ${pct}% chance you'd recall this word ` +
          `right now. Falls as time passes and jumps back up when you meet ` +
          `or review it.`
        }
      >
        recall <span className="tabular-nums text-text/80">{pct}%</span>
      </span>
      <span
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
        aria-hidden="true"
      >
        <span
          className="block h-full rounded-full bg-word-known"
          style={{ width: `${pct}%` }}
        />
      </span>
    </span>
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

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={
        "rounded-card border border-dashed border-border bg-surface p-6 " +
        "text-center text-sm text-muted"
      }
    >
      {children}
    </div>
  );
}
