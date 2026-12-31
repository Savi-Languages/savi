import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { readerOrigin, useRoute } from "../lib/navigation";
import { subscribeStudyAccount } from "../lib/studyAccountRevision";
import {
  readingAccountScope,
  ReadingRepository,
  type CachedReading,
} from "../lib/readingRepository";
import LoadingLabel from "./LoadingLabel";
import { ReaderSession } from "./reader/ReaderSession";

export { ReaderSession } from "./reader/ReaderSession";

type ReaderProps = {
  id: string;
  onBack: () => void;
  fromShow?: boolean;
};

function currentScope() {
  try {
    return readingAccountScope();
  } catch {
    return null;
  }
}

export default function ReaderView(props: ReaderProps) {
  const scope = useSyncExternalStore(subscribeStudyAccount, currentScope);
  const [openedFor] = useState(scope);
  // A different tab can switch profiles before the auth screen remounts.
  // Never reopen a private route using the next learner's credentials.
  if (!scope || scope !== openedFor)
    return (
      <div className="reading-loading coast-opening">
        <p role="alert">Account changed. Reopen the book from your library.</p>
        <button onClick={props.onBack}>Back</button>
      </div>
    );
  return <ActiveReader {...props} />;
}

function ActiveReader({ id, onBack, fromShow }: ReaderProps) {
  const route = useRoute();
  const encounter =
    route.page === "reading" && route.bookId === id
      ? route.encounter
      : undefined;
  const origin = readerOrigin();
  const backLabel =
    origin === "/home"
      ? "Back to Home"
      : origin === "/stats/saved"
        ? "Back to Saved"
        : fromShow
          ? "Back to episodes"
          : "Back to reading library";
  const repository = useMemo(() => new ReadingRepository(), []),
    [loaded, setLoaded] = useState<CachedReading | null>(null),
    [attempt, setAttempt] = useState(0),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setLoaded(null);
    setError("");
    repository
      .open(id)
      .then((book) => {
        if (alive) setLoaded(book);
      })
      .catch((e) => {
        if (alive)
          setError(e instanceof Error ? e.message : "Could not open the book.");
      });
    return () => {
      alive = false;
    };
  }, [id, repository, attempt]);
  if (!loaded || loaded.record.document.id !== id)
    return (
      <div className="reading-loading coast-opening">
        <button onClick={onBack}>{backLabel}</button>
        <p role={error ? "alert" : "status"}>
          {error || <LoadingLabel>Opening your book…</LoadingLabel>}
        </p>
        {error && (
          <button onClick={() => setAttempt((n) => n + 1)}>Retry</button>
        )}
      </div>
    );
  return (
    <ReaderSession
      key={loaded.record.document.id}
      initial={loaded.record}
      pending={
        loaded.roaming ? loaded.roaming.dirty.length > 0 : loaded.pending
      }
      repository={repository}
      onBack={onBack}
      showBookmarks={!encounter && origin === "/stats/saved"}
      showOptions={
        route.page === "reading" && route.bookId === id && route.bookOptions
      }
      encounter={encounter}
      backLabel={backLabel}
    />
  );
}
