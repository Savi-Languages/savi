import LoadMore from "./LoadMore";
import { useState, useMemo } from "react";
import type { ReadingDocument } from "../lib/reading";
import ChoiceGroup from "../coast/ChoiceGroup";
import { hiraganaReading } from "../lib/readingFurigana";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";

function normalize(text: string) {
  return hiraganaReading(text.normalize("NFKC"))
    .toLocaleLowerCase()
    .replace(/\s/g, "");
}

export default function FindBook({
  doc,
  bookmarks,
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
  bookmarkTab: boolean;
  current: number;
  saved: number;
  known: number | null;
  choose: (index: number, resume?: boolean) => void;
  close: () => void;
  format: (ms: number) => string;
}) {
  const [tab, setTab] = useState<"passages" | "bookmarks">(
    bookmarkTab ? "bookmarks" : "passages",
  );
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const ids = useMemo(() => {
    const needle = normalize(query);
    const source =
      tab === "bookmarks"
        ? [...bookmarks].sort((a, b) => a - b)
        : doc.sentences.map((_, i) => i);
    return source.filter((i) => {
      const line = doc.sentences[i];
      if (!line) return false;
      if (!needle || normalize(line.text).includes(needle)) return true;
      const reading =
        line.words?.map((w) => w.reading ?? w.text).join("") ?? "";
      return (
        normalize(reading).includes(needle) ||
        line.furigana?.some((word) => normalize(word.reading).includes(needle))
      );
    });
  }, [doc, query, bookmarks, tab]);
  return (
    <ReadingDialog
      surface="search"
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
            if (Number.isInteger(n) && n >= 1 && n <= doc.sentences.length)
              choose(n - 1);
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
      <div className="coast-find-book">
        <label>
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label="Find in book"
            placeholder="Word or reading"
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
        {ids.slice(0, limit).map((i) => {
          const line = doc.sentences[i];
          return (
            <button
              className="coast-passage-match"
              key={i}
              aria-current={i === current || undefined}
              onClick={() => choose(i)}
            >
              <span>
                Passage {i + 1}
                {line.startMs !== undefined && (
                  <time>{format(line.startMs)}</time>
                )}
                {i === current && " Current"}
              </span>
              <strong lang={doc.lang}>{line.text}</strong>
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
