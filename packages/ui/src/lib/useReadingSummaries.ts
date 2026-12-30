import { usePageSnapshot } from "../lib/usePageSnapshot";
import { useEffect, useState } from "react";
import { useLibraryRevision } from "./libraryRevision";
import type { ReadingSummary } from "./reading";
import { ReadingRepository } from "./readingRepository";

export function useReadingSummaries() {
  const revision = useLibraryRevision();
  const [books, setBooks] = usePageSnapshot<ReadingSummary[] | undefined>(
    "books",
    undefined,
  );
  const [error, setError] = useState(false);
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
          setBooks(result.books);
        }
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [revision]);
  return { books, error };
}
