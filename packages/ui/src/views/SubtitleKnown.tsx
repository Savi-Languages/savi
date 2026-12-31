import { useEffect, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { formatDuration } from "../lib/format";
import { api } from "../lib/instances";
import { useStudyAccountRevision } from "../lib/studyAccountRevision";
import { studyProgress } from "../lib/studyProgress";
import { searchKey } from "../lib/transcriptSearch";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
import LoadMore from "./LoadMore";
import ReadingDialog from "./ReadingDialog";

type Props = { lang: string; close: () => void };

export default function SubtitleKnown(props: Props) {
  const key = JSON.stringify([props.lang, useStudyAccountRevision()]);
  return <KnownList key={key} {...props} />;
}

function KnownList({ lang, close }: Props) {
  const [guard] = useState(() => guardAccount(api));
  const [rows, setRows] = useState<WatchReviewItem[]>();
  const [query, search] = useState("");
  const [limit, setLimit] = useState(20);
  const [retry, reload] = useState(0);
  const [error, setError] = useState("");
  const [message, announce] = useState("");
  const [pending, setPending] = useState<string>();
  const attempts = useRef(new Map<string, string>());
  const writing = useRef(false);

  useEffect(() => {
    const request = new AbortController();
    setError("");
    // Marking a word Known in the extension doesn't require a bookmark.
    // A fresh list also covers decisions from another device or session.
    void watchReviewRequest<{ items: WatchReviewItem[] }>(
      "?known=true",
      "GET",
      undefined,
      request.signal,
    )
      .then(({ items }) => {
        guard();
        if (request.signal.aborted) return;
        setRows(
          items
            .filter(
              (row) =>
                row.lang === lang &&
                row.id &&
                row.focus.trim() &&
                row.feedback === "already_known" &&
                row.learningKind !== "listening" &&
                !row.episodeId.startsWith("reading:"),
            )
            .sort((a, b) => b.createdAtMs - a.createdAtMs),
        );
      })
      .catch(() => {
        if (!request.signal.aborted) setError("Couldn’t load known words.");
      });
    return () => request.abort();
  }, [guard, lang, retry]);

  async function undo(row: WatchReviewItem) {
    if (writing.current || !rows) return;
    writing.current = true;
    setPending(row.id);
    announce("");
    setError("");
    try {
      guard();
      const progress = studyProgress();
      const actionId = attempts.current.get(row.id) ?? crypto.randomUUID();
      attempts.current.set(row.id, actionId);
      const updated = await watchReviewRequest<WatchReviewItem>(
        "/" + encodeURIComponent(row.id),
        "PUT",
        { rating: "undo_known", actionId },
      );
      guard();
      if (
        updated.id !== row.id ||
        updated.lang !== lang ||
        updated.episodeId !== row.episodeId ||
        updated.lineStartMs !== row.lineStartMs ||
        updated.lineEndMs !== row.lineEndMs ||
        updated.lineText !== row.lineText ||
        updated.focus !== row.focus ||
        updated.learningKind === "listening" ||
        updated.feedback != null ||
        !["candidate", "scheduled"].includes(updated.state ?? "")
      ) {
        throw Error("Unconfirmed subtitle correction");
      }
      attempts.current.delete(row.id);
      if (row.episodeId) progress.confirmDecision(updated);
      const remaining = rows.filter((item) => item.id !== row.id);
      setRows(remaining);
      const another = remaining.find(
        (item) => item.focus.trim() === row.focus.trim(),
      );
      // The shared word index may have pointed at the removed occurrence.
      if (another?.episodeId) progress.confirmDecision(another);
      announce(
        another
          ? "Removed this mark. Another occurrence is still marked known."
          : "Removed the Known mark for " + row.focus + ".",
      );
    } catch {
      setError("Couldn’t confirm the change. Try again or reopen the list.");
    } finally {
      writing.current = false;
      setPending(undefined);
    }
  }
  const term = searchKey(query);
  const matches = rows?.filter(
    (row) =>
      !term ||
      [row.focus, row.meaning, row.show, row.episodeTitle].some((value) =>
        searchKey(value || "").includes(term),
      ),
  );
  return (
    <ReadingDialog page title="Words marked known" onClose={close}>
      <section className="decisions">
        <p>Undo one subtitle mark at a time. Saved bookmarks stay in place.</p>
        <input
          type="search"
          aria-label="Search known words or shows"
          placeholder="Search words or shows"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            setLimit(20);
          }}
        />
        {error && (
          <p role="alert">
            {error}{" "}
            {!rows && (
              <button onClick={() => reload((n) => n + 1)}>Retry</button>
            )}
          </p>
        )}
        {!rows && !error && <p role="status">Loading known words…</p>}
        {message && <p role="status">{message}</p>}
        {matches?.length === 0 && (
          <p>
            {rows?.length
              ? "No matching words."
              : "No words marked known from subtitles."}
          </p>
        )}
        {matches?.slice(0, limit).map((row) => (
          <article key={row.id}>
            <strong lang={lang}>{row.focus}</strong>
            {row.meaning && <p>{row.meaning}</p>}
            <small>
              {!row.episodeId
                ? "Source unavailable"
                : [
                    row.show,
                    row.episodeTitle,
                    row.textTiming !== "untimed" &&
                      formatDuration(row.lineStartMs),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </small>
            <div className="decision-actions">
              <button
                type="button"
                disabled={!!pending}
                onClick={() => void undo(row)}
              >
                {pending === row.id ? "Undoing…" : "Undo Known"}
              </button>
            </div>
          </article>
        ))}
        {matches && matches.length > limit && (
          <LoadMore count={limit} load={() => setLimit((n) => n + 20)} />
        )}
      </section>
    </ReadingDialog>
  );
}
