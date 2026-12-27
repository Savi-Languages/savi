import { usePageSnapshot } from "../lib/usePageSnapshot";
import { useEffect, useState } from "react";
import type { ReadingSummary } from "./reading";
import { ReadingRepository } from "./readingRepository";

export function useReadingSummaries() {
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
        if (active) setBooks(result.books);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return { books, error };
}
