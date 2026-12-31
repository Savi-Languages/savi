import { usePageSnapshot } from "../lib/usePageSnapshot";
import { useEffect, useState } from "react";
import { useLibraryRevision } from "./libraryRevision";
import type { ReadingSummary } from "./reading";
import { ReadingRepository, readingAccessDenied } from "./readingRepository";

export function useReadingSummaries(): {
  books: ReadingSummary[] | undefined;
  error: boolean;
  onlineOnly?: ReadingSummary[];
} {
  const revision = useLibraryRevision();
  const [books, setBooks] = usePageSnapshot<ReadingSummary[] | undefined>(
    "books",
    undefined,
  );
  const [error, setError] = useState(false);
  // Index-only titles can identify a saved location, but are not readable
  // books. Keep them out of the shared library preview.
  const [onlineOnly, setOnlineOnly] = useState<ReadingSummary[]>();
  useEffect(() => {
    let active = true;
    async function readLibrary() {
      return new ReadingRepository().list((cached) => {
        if (active && !books) setBooks(cached);
      });
    }
    void readLibrary().then(
      (result) => {
        if (active) {
          setError(false);
          setOnlineOnly(result.onlineOnly);
          setBooks(result.books);
        }
      },
      (failure) => {
        if (!active) return;
        setOnlineOnly(undefined);
        if (readingAccessDenied(failure)) setBooks(undefined);
        setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [revision]);
  return { books, error, onlineOnly };
}
