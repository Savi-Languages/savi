import LoadMore from "./LoadMore";
import { useState, useMemo, useEffect } from "react";
import type { ReadingDocument } from "../lib/reading";
import ChoiceGroup from "../coast/ChoiceGroup";
import { useSearchList } from "../lib/useSearchReturn";
import { indexPassage, searchPassages } from "../lib/transcriptSearch";
import { useSearchReadings } from "../lib/useSearchReadings";
import type { AnnotatedToken } from "../lib/types";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import type { ReadingRepository } from "../lib/readingRepository";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";

export default function FindBook({
  doc,
  bookmarks,
  scope,
  repository,
  annotations,
  bookmarkTab,
  current,
  saved,
  known,
  choose,
  close,
  format,
}: {
  doc: ReadingDocument;
  bookmarks: number[];
  scope: string;
  repository: ReadingRepository;
  annotations: ReadonlyMap<number, AnnotatedToken[]>;
  bookmarkTab: boolean;
  current: number;
  saved: number;
  known: number | null;
  choose: (index: number, resume?: boolean) => void;
  close: () => void;
  format: (ms: number) => string;
}) {
  const [translations, setTranslations] = useState<Map<number, string>>();
  const {
    container,
    saved: previous,
    open,
  } = useSearchList(scope, !!translations);
  const [tab, setTab] = useState<"passages" | "bookmarks">(
    (previous ? previous.filter === "bookmarks" : bookmarkTab)
      ? "bookmarks"
      : "passages",
  );
  const [query, setQuery] = useState(previous?.query ?? "");
  const [limit, setLimit] = useState(previous?.limit ?? 25);
  useEffect(() => {
    let current = true;
    void new ReadingStudyCache(repository).bookTranslations(doc).then(
      (rows) => {
        if (current) setTranslations(rows);
      },
      () => {
        if (current) setTranslations(new Map());
      },
    );
    return () => {
      current = false;
    };
  }, [doc, repository]);
  const withReadings = useSearchReadings(repository, doc.lang);
  const rows = useMemo(
    () =>
      doc.sentences.map((line, i) =>
        indexPassage(
          withReadings(line, annotations.get(i)),
          i,
          doc.lang,
          annotations.get(i),
          translations?.get(i),
        ),
      ),
    [doc, annotations, translations, withReadings],
  );
  const ids = useMemo(() => {
    const selected = new Set(bookmarks);
    return searchPassages(
      tab === "bookmarks" ? rows.filter((r) => selected.has(r.index)) : rows,
      query,
    );
  }, [rows, query, bookmarks, tab]);
  function go(index: number) {
    open({ query, filter: tab, limit });
    choose(index);
  }
  return (
    <ReadingDialog
      sheet
      title="Book contents"
      heading="Find in book"
      onClose={close}
      footer={
        <form
          className="coast-jump"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(new FormData(e.currentTarget).get("passage"));
            if (!Number.isInteger(n) || n < 1 || n > doc.sentences.length)
              return;
            if (query.trim() || tab === "bookmarks") go(n - 1);
            else choose(n - 1);
          }}
        >
          <label>
            Go to passage
            <input
              name="passage"
              defaultValue={current + 1}
              type="number"
              required
              min="1"
              max={doc.sentences.length}
              step="1"
              placeholder={`1–${doc.sentences.length}`}
            />
          </label>
          <button type="submit">Go</button>
        </form>
      }
    >
      <div ref={container} className="coast-find-book">
        <label>
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label="Find in book"
            placeholder="Word, reading or translation"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(25);
            }}
          />
        </label>
        <ChoiceGroup
          kind="filter"
          label="Search in"
          options={
            [
              { value: "passages", label: "Passages" },
              { value: "bookmarks", label: "Saved" },
            ] as const
          }
          value={tab}
          onChange={(v) => {
            setTab(v);
            setLimit(25);
          }}
        />
        <div role="status">
          {query.trim()
            ? ids.length + (ids.length === 1 ? " result" : " results")
            : doc.sentences.length.toLocaleString() +
              " passages · " +
              bookmarks.length +
              " saved"}
          {known !== null && <small>{known}% known</small>}
        </div>
        {doc.chapters?.length && !query ? (
          <details>
            <summary>Chapters</summary>
            {doc.chapters.map((ch) => (
              <button key={ch.sentence} onClick={() => choose(ch.sentence)}>
                {ch.title}
              </button>
            ))}
          </details>
        ) : null}
        {!ids.length && (
          <p>{query ? "No matching passages" : "No saved passages yet"}</p>
        )}
        {ids.slice(0, limit).map(({ index: i, match, translation }) => {
          const line = doc.sentences[i];
          return (
            <button
              className="coast-passage-match"
              key={i}
              aria-current={i === current || undefined}
              onClick={() => go(i)}
            >
              <span>
                Passage {i + 1}
                {line.startMs !== undefined && (
                  <time>{format(line.startMs)}</time>
                )}
                {i === current && " Current"}
                {query.trim() && " · " + match}
              </span>
              <strong lang={doc.lang}>{line.text}</strong>
              {match === "Translation" && (
                <small lang="en">{translation}</small>
              )}
            </button>
          );
        })}
        {limit < ids.length && (
          <LoadMore count={limit} load={() => setLimit(limit + 25)} />
        )}
        <button onClick={() => choose(saved, true)}>Resume reading</button>
      </div>
    </ReadingDialog>
  );
}
