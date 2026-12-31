import { useCallback, useEffect, useState } from "react";
import type { ReadingSentence } from "./reading";
import type { ReadingRepository } from "./readingRepository";
import { segmentReadingText } from "./readingStudy";
import { ReadingStudyCache } from "./readingStudyCache";
import type { AnnotatedToken } from "./types";

// The reader analyzes one page at a time. Searching an unopened page or an
// offline recording must not upload the full document for annotation.
export function useSearchReadings(repository: ReadingRepository, lang: string) {
  const [saved, setSaved] = useState<{
    repository: ReadingRepository;
    lang: string;
    words: Map<string, string[]>;
  }>();
  useEffect(() => {
    if (!/^ja(-|$)/i.test(lang)) return;
    let current = true;
    void new ReadingStudyCache(repository).dictionaryReadings(lang).then(
      (words) => {
        if (current) setSaved({ repository, lang, words });
      },
      () => {
        if (current) setSaved(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [repository, lang]);
  return useCallback(
    (line: ReadingSentence, annotations?: readonly AnnotatedToken[]) => {
      if (
        saved?.repository !== repository ||
        saved.lang !== lang ||
        !saved.words.size
      )
        return line;
      return supplementReadings(line, annotations, lang, saved.words);
    },
    [repository, lang, saved],
  );
}

function supplementReadings(
  line: ReadingSentence,
  annotations: readonly AnnotatedToken[] | undefined,
  lang: string,
  dictionary: ReadonlyMap<string, string[]>,
) {
  // Reserve explicit readings first, even if a dictionary token overlaps
  // just part of the original word. Partial annotations leave gaps to fill.
  const guides: { start: number; word: string; reading: string }[] = [];
  function add(tokens: readonly { text: string; reading?: string }[]) {
    let cursor = 0;
    for (const { text: word, reading } of tokens) {
      const start = line.text.indexOf(word, cursor);
      if (!word || start < 0) continue;
      const end = start + word.length;
      cursor = end;
      if (
        reading?.trim() &&
        !guides.some((g) => start < g.start + g.word.length && end > g.start)
      )
        guides.push({ start, word, reading });
    }
  }
  if (line.furigana)
    add(line.furigana.map(({ word, reading }) => ({ text: word, reading })));
  if (annotations?.map((t) => t.text).join("") === line.text) add(annotations);
  if (line.words) add(line.words);
  const original = guides.length;
  add(
    segmentReadingText(line.text, lang).map(({ text }) => {
      const readings = dictionary.get(text);
      return {
        text,
        reading: readings?.length === 1 ? readings[0] : undefined,
      };
    }),
  );
  if (guides.length === original) return line;
  const furigana = guides.sort((a, b) => a.start - b.start);
  return { ...line, furigana };
}
