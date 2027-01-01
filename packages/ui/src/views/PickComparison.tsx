import { useEffect, useRef, useState } from "react";
import { passageDestination } from "../lib/libraryPassages";
import { navigate } from "../lib/navigation";
import type { ReadingDocument, ReadingSummary } from "../lib/reading";
import {
  readingAccountScope,
  ReadingRepository,
} from "../lib/readingRepository";
import { compareTranscript } from "../lib/recommendationComparison";
import { indexPassage } from "../lib/transcriptSearch";
import ReadingDialog from "./ReadingDialog";
import "./pickComparison.css";

type Profile = ReadonlyMap<string, string>;
type Comparison = {
  doc: ReadingDocument;
  result: Awaited<ReturnType<typeof compareTranscript>>;
  profile: Profile;
  signal: AbortSignal;
  repo: ReadingRepository;
};

export default function PickComparison({
  books,
  profile,
  checking,
}: {
  books: ReadingSummary[];
  profile?: Profile;
  checking: boolean;
}) {
  const [open, show] = useState(false);
  const [left, first] = useState("");
  const [right, second] = useState("");
  const request = useRef(0);
  function claimVisit() {
    const id = ++request.current;
    return () => request.current === id;
  }
  if (books.length < 2) return null;
  const a = books.find((b) => b.id === left) ?? books[0];
  const b =
    books.find((row) => row.id === right && row.id !== a.id) ??
    books.find((row) => row.id !== a.id)!;
  return (
    <>
      <button className="compare-picks" onClick={() => show(true)}>
        Compare saved titles
      </button>
      {open && (
        <ReadingDialog
          title="Compare saved titles"
          onClose={() => {
            request.current++;
            show(false);
          }}
        >
          <div className="pick-comparison">
            <p>
              These estimates count every use of a word in each full text. They
              do not measure comprehension. Your shelf uses distinct tracked
              words near your current place.
            </p>
            {checking ? (
              <p role="status">Checking your vocabulary…</p>
            ) : !profile ? (
              <p role="alert">
                Vocabulary unavailable. Reconnect and reopen Discover.
              </p>
            ) : (
              [a, b].map((book, i) => (
                <section key={i}>
                  {books.length === 2 ? (
                    <h3 lang={book.lang}>{book.title}</h3>
                  ) : (
                    <label>
                      {i ? "Second title" : "First title"}
                      <select
                        value={book.id}
                        onChange={(e) => {
                          request.current++;
                          (i ? second : first)(e.target.value);
                        }}
                      >
                        {books.map((row) => (
                          <option
                            key={row.id}
                            value={row.id}
                            disabled={row.id === (i ? a : b).id}
                          >
                            {row.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <Estimate
                    key={book.id}
                    book={book}
                    profile={profile}
                    claimVisit={claimVisit}
                  />
                  <button
                    onClick={() => {
                      request.current++;
                      navigate({ page: "reading", bookId: book.id });
                    }}
                  >
                    Open {book.title}
                  </button>
                </section>
              ))
            )}
          </div>
        </ReadingDialog>
      )}
    </>
  );
}

function Estimate({
  book,
  profile,
  claimVisit,
}: {
  book: ReadingSummary;
  profile: Profile;
  claimVisit: () => () => boolean;
}) {
  const [saved, set] = useState<Comparison | null>();
  const [changed, warn] = useState(false);
  useEffect(() => {
    const repo = new ReadingRepository();
    const controller = new AbortController();
    const { signal } = controller;
    set(undefined);
    warn(false);
    async function load() {
      const doc = await repo.cachedDocument(book.id);
      if (
        !doc ||
        doc.id !== book.id ||
        doc.lang !== book.lang ||
        doc.sentences.length !== book.sentenceCount ||
        doc.source?.sidecarHash !== book.source?.sidecarHash
      )
        return null;
      const result = await compareTranscript(doc, profile, signal);
      return { doc, result, profile, repo, signal };
    }
    void load()
      .then((value) => {
        if (!signal.aborted && readingAccountScope() === repo.scope) set(value);
      })
      .catch(() => {
        // Reading the account can also fail during sign-out.
        if (!signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [book, profile]);
  if (saved === null)
    return <p>Open this title to save the latest text on this device.</p>;
  if (!saved || saved.profile !== profile)
    return <p role="status">Comparing the saved text…</p>;
  const { doc, result, signal, repo } = saved;
  const { coverage, projected, total, unassessed, unfamiliar } = result;
  if (!total) return <p>No spoken words found in this text.</p>;
  if (coverage === undefined || projected === undefined)
    return <p>No vocabulary matches yet. Open a title to start learning.</p>;

  async function visit(index: number) {
    const current = claimVisit();
    warn(false);
    try {
      const route = await passageDestination(
        repo,
        { id: doc.id, title: doc.title, bookId: doc.id, lines: [] },
        indexPassage(doc.sentences[index], index, doc.lang),
      );
      if (!signal.aborted && current() && repo.scope === readingAccountScope())
        navigate(route);
    } catch {
      if (!signal.aborted && current()) warn(true);
    }
  }
  return (
    <>
      <p>
        <strong>
          {percent(coverage)}% of {total} word uses
        </strong>{" "}
        match known words. {unfamiliar} distinct unfamiliar
        {unfamiliar === 1 ? " word" : " words"}.
        {unassessed > 0 && (
          <>
            {" "}
            {unassessed} {unassessed === 1 ? "use is" : "uses are"} unassessed.
          </>
        )}
      </p>
      {result.prepare.length > 0 && (
        <>
          <p>
            With these words, coverage could reach {percent(projected)}%. Choose
            a word to open its line.
          </p>
          {result.prepare.map(({ word, count, index }) => (
            <button key={word} onClick={() => void visit(index)}>
              <span lang={doc.lang}>{word}</span> · {count}
              {count === 1 ? " use" : " uses"} · Line {index + 1}
            </button>
          ))}
        </>
      )}
      {changed && <p role="alert">This text changed. Reopen the comparison.</p>}
    </>
  );
}

function percent(value: number) {
  if (value > 99.9 && value < 100) return ">99.9";
  if (value > 0 && value < 0.1) return "<0.1";
  return Math.round(value * 10) / 10;
}
