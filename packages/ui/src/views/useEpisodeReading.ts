import { readingPercent } from "../lib/reading";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReadingSummary } from "../lib/reading";
import { ReadingRepository } from "../lib/readingRepository";
import {
  latestEpisodeReadings,
  readingEpisodeKey,
} from "../lib/episodeReading";
import { prepareEpisodeReading } from "../lib/episodeReadingLibrary";
import { navigate } from "../lib/navigation";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { toSaviError, type SaviError } from "../lib/saviError";

export function readingProgress(book?: ReadingSummary) {
  if (!book || book.progress.archived) return "";
  if (book.progress.finished) return "Finished";
  const percent = readingPercent(book);
  return percent ? `${percent}% read` : "Started";
}

/** Loading progress must never delay or disable playback. Only an explicit
 * Read action can create a transcript snapshot. */
export function useEpisodeReading(showKey?: string) {
  const repository = useMemo(() => new ReadingRepository(), []);
  const [books, setBooks] = usePageSnapshot(
    "episode-map",
    new Map<string, ReadingSummary>(),
  );
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState("");
  const openAttempt = useRef(0);
  const [openFailure, setOpenFailure] = useState<{
    key: string;
    fault: SaviError;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    void repository.list().then(
      (r) => {
        if (!alive) return;
        const index = new Map<string, ReadingSummary>();
        for (const book of latestEpisodeReadings(r.books)) {
          if (book.source) index.set(book.source.episodeKey, book);
        }
        setBooks(index);
        setFailed(false);
      },
      () => {
        if (!alive) return;

        setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [repository, revision]);
  useEffect(() => {
    return () => {
      openAttempt.current++;
    };
  }, [showKey]);
  async function open(ep: LibraryEpisode) {
    const key = readingEpisodeKey(ep);
    if (busy === key) return;
    const attempt = ++openAttempt.current;
    setBusy(key);
    setOpenFailure(null);
    try {
      const record = await prepareEpisodeReading(repository, ep);
      if (attempt === openAttempt.current)
        navigate({ page: "reading", bookId: record.document.id, showKey });
    } catch (e) {
      if (attempt === openAttempt.current)
        setOpenFailure({
          key,
          fault: toSaviError(e, {
            component: "ui.episodeList",
            code: "reading_unloadable",
          }),
        });
    } finally {
      if (attempt === openAttempt.current) setBusy("");
    }
  }

  return {
    books,
    busy,
    open,
    openFailure,
    failed,
    retry: () => setRevision((n) => n + 1),
  };
}
