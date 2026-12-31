import SavedSourceActions from "./SavedSourceActions";
import { exactSavedLine, savedPassages } from "../lib/savedSources";
import type { ReadingDocument } from "../lib/reading";
import { capturedReading } from "../lib/readingMarks";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import { useSavedItems } from "./useSavedItems";
import { useSavedStudyStatus, type SavedStatus } from "./savedStudyStatus";
import { sourceKey } from "../lib/studyProgress";
import { searchKey } from "../lib/transcriptSearch";
import Picker from "./Picker";
import LoadMore from "./LoadMore";
import LoadingLabel from "./LoadingLabel";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import EncounterHistory from "./EncounterHistory";
import { useHistorySources, useHistorySource } from "../lib/useHistorySources";
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { WatchReviewItem } from "../lib/watchReview";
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
  const { books, error, onlineOnly } = useReadingSummaries();
  const repo = useMemo(() => new ReadingRepository(), []);
  const [docs, update] = useState(new Map<string, ReadingDocument>());
  const [issue, report] = useState("");
  const [limit, more] = useState(24);
  const selection = useRef(0);
  const missing = useRef(new Set<string>());
  useLayoutEffect(() => {
    report("");
    return () => {
      selection.current++;
    };
  }, [lang, query, error]);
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
  const online = new Set(onlineOnly?.map((book) => book.id));
  const saved = savedPassages(
    [...books, ...(onlineOnly ?? [])].filter((book) =>
      matchesLanguage(book.lang, lang),
    ),
    docs,
    query,
  );
  async function open(row: (typeof saved)[number]) {
    const request = ++selection.current;
    const key = row.id + ":" + row.index;
    const current = () =>
      request === selection.current && repo.scope === readingAccountScope();
    report("");
    try {
      // An open can cache the document even if its mark is gone. A retry
      // must check the mark again instead of trusting that cached copy.
      const cached = missing.current.has(key)
        ? undefined
        : await repo.cachedRecord(row.id);
      if (!current()) return;
      const record = cached ?? (await repo.open(row.id)).record;
      if (!current()) return;
      const doc = record.document;
      // A downloaded book can predate the shelf. Capture marks also sync
      // independently from the document revision.
      const authoritative =
        !cached || (!capturedReading(doc) && record.version >= row.version);
      if (authoritative && !record.progress.bookmarks.includes(row.index)) {
        missing.current.add(key);
        throw Error("Bookmark removed");
      }
      if (doc.id !== row.id) throw Error("Source changed");
      missing.current.delete(key);
      const text = row.line?.text ?? doc.sentences[row.index]?.text;
      navigate(exactSavedLine(doc, row.index, text, false));
    } catch {
      if (request === selection.current)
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
            {online.has(row.id) && " · Online only"}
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
type SavedSelection = {
  handle: string;
  id: string;
  tab: (typeof sections)[number];
  q: string;
  filter: string;
};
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
  const [selection, remember] = usePageSnapshot<SavedSelection | undefined>(
    "saved-selection:" + lang,
    undefined,
  );
  const [tab, setTab] = useState<(typeof sections)[number]>("Words");
  const [limit, setLimit] = useState(24);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => setLimit(24), [q, filter, tab]);
  const [selectedId, setSelected] = useState<string>();
  useEffect(() => {
    if (!selection) return;
    // goBack can mount Saved before the browser switches history entries.
    function restore() {
      if (!selection || selection.handle !== history.state?.savedSelection)
        return;
      setTab(selection.tab);
      setQ(selection.q);
      setFilter(selection.filter);
      setSelected(selection.id);
      remember(undefined);
    }
    window.addEventListener("popstate", restore);
    restore();
    return () => window.removeEventListener("popstate", restore);
  }, [selection, remember]);
  const { items, failed, setRetry, remove } = useSavedItems(lang, true);
  const statusFor = useSavedStudyStatus(items);
  const selected = items?.find((item) => item.id === selectedId);
  function close() {
    remember(undefined);
    setSelected(undefined);
  }
  const query = searchKey(q);
  // Keep the full history for the detail view. Show each exact source
  // once, even when the match came from an older review of that item.
  const groups = useMemo(() => {
    if (!items) return;
    const bySource = new Map<string, WatchReviewItem[]>();
    for (const i of items) {
      const key = sourceKey(i);
      const group = bySource.get(key);
      if (group) group.push(i);
      else bySource.set(key, [i]);
    }
    return [...bySource.values()];
  }, [items]);
  const candidates = useMemo(
    () =>
      groups?.flatMap((group) => {
        const item = group.find((i) => i.kind === "bookmark") ?? group[0];
        if (category(item) !== tab) return [];
        const status = statusFor(item);
        if (filter === "scheduled" && status !== "Learning") return [];
        if (filter === "known" && status !== "Known") return [];
        if (filter === "bookmark" && status !== "Saved") return [];
        const direct =
          !query ||
          group.some((i) =>
            searchKey([i.focus, i.meaning].join(" ")).includes(query),
          );
        const sources = direct
          ? []
          : group.filter((i) =>
              searchKey(
                [i.lineText, i.show, i.episodeTitle].join(" "),
              ).includes(query),
            );
        return direct || sources.length ? [{ item, direct, sources }] : [];
      }),
    [groups, tab, filter, query, statusFor],
  );
  const checks = useMemo(() => {
    const verify = new Set<WatchReviewItem>();
    for (const row of candidates ?? []) {
      for (const match of row.sources) verify.add(match);
      if (!row.item.focus || !row.item.meaning) verify.add(row.item);
    }
    return [...verify];
  }, [candidates]);
  const valid = useHistorySources(checks);
  const rows = candidates?.flatMap(({ item, direct, sources }) =>
    direct || sources.some((match) => valid?.has(match)) ? [item] : [],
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
                {rows.length}{" "}
                {rows.length === 1
                  ? tab.slice(0, -1).toLowerCase()
                  : tab.toLowerCase()}
              </span>
              <Picker
                label="Saved status"
                value={filter}
                change={setFilter}
                items={[
                  ["", "All statuses"],
                  ["bookmark", "Saved"],
                  ["scheduled", "Learning"],
                  ["known", "Known"],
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
              onClick={() => setSelected(item.id)}
            >
              <span>
                <strong lang={lang}>
                  {item.focus ||
                    (valid?.has(item) ? item.lineText : "Saved moment")}
                </strong>
                <small>
                  {item.meaning || (valid?.has(item) ? item.episodeTitle : "")}
                </small>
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
          status={statusFor(selected)}
          openRoute={(route) => {
            // Only a handle enters browser history. Resolve the ID against
            // the current account's saved items when the learner comes back.
            try {
              const handle = crypto.randomUUID();
              history.replaceState(
                { ...history.state, savedSelection: handle },
                "",
              );
              remember({ handle, id: selected.id, q, tab, filter });
            } catch {
              // A host can disable history writes and still open the source.
            }
            navigate(route);
          }}
          remove={async (item) => {
            await remove(item);
            setSelected((current) =>
              current === selected.id ? undefined : current,
            );
          }}
          onClose={close}
        />
      )}
    </section>
  );
}

export function SavedDetail({
  items,
  selected,
  status,
  lang,
  onClose,
  openRoute = navigate,
  remove,
}: {
  openRoute?: typeof navigate;
  remove?: (item: WatchReviewItem) => Promise<void>;
  items?: WatchReviewItem[];
  selected: WatchReviewItem;
  status?: SavedStatus;
  lang: string;
  onClose: () => void;
}) {
  const [history, showHistory] = useState(true);
  const verified = useHistorySource(selected, !history);
  if (selected.focus && history)
    return (
      <EncounterHistory
        selected={selected}
        status={status}
        verified={verified}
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
      title={
        selected.focus || (verified ? selected.episodeTitle : "Saved moment")
      }
      onClose={onClose}
      sheet
    >
      {verified ? (
        <p lang={lang}>{selected.lineText}</p>
      ) : (
        <p>
          {verified === false
            ? "Source unavailable on this device"
            : "Checking source…"}
        </p>
      )}
      <div className="encounter">
        <article>
          <SavedSourceActions
            item={selected}
            verified={!!verified}
            close={onClose}
            openRoute={openRoute}
            remove={remove ? () => remove(selected) : undefined}
          />
        </article>
      </div>
      {verified && selected.focus && (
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
