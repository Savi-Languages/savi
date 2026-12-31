import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { knowledgeRevision, subscribeKnowledge } from "./knowledgeChanges";
import { searchVocabulary, refreshKnownVocabulary } from "./knownVocabulary";
import { useLibraryRevision } from "./libraryRevision";
import { localPassages, type PassageSource } from "./libraryPassages";
import type { ReadingSummary } from "./reading";
import { ReadingRepository } from "./readingRepository";
import { ReadingStudyCache } from "./readingStudyCache";
import { definitionHints, searchPassages, searchKey } from "./transcriptSearch";
import type { WatchReviewItem } from "./watchReview";

export function useLibraryPassages(
  lang: string,
  books: ReadingSummary[] | undefined,
  items: WatchReviewItem[] | undefined,
  query: string,
  active: boolean,
  unfamiliar: boolean,
) {
  const revision = useLibraryRevision();
  const knowledge = useSyncExternalStore(subscribeKnowledge, knowledgeRevision);
  const [retry, reload] = useState(0);
  const request = useMemo(
    () => ({ books, lang, revision, knowledge, retry }),
    [books, lang, revision, knowledge, retry],
  );
  const [index, update] = useState<{
    request: typeof request;
    sources: PassageSource[];
    incomplete: boolean;
    meanings?: Map<string, string[]>;
    known?: ReturnType<typeof searchVocabulary>;
  }>();
  const lookup = useMemo(() => ({ lang, items, revision }), [
    lang, items, revision,
  ]);
  const [readings, setReadings] = useState<{
    lookup: typeof lookup;
    words: Map<string, string[]>;
  }>();
  useEffect(() => {
    if (!lookup.items?.length || !/^ja(-|$)/i.test(lookup.lang)) return;
    let current = true;
    const cache = new ReadingStudyCache(new ReadingRepository());
    void cache.dictionaryReadings(lookup.lang).then(
      (words) => {
        if (current) setReadings({ lookup, words });
      },
      () => {
        if (current) setReadings(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [lookup]);
  useEffect(() => {
    if (!active || !books || index?.request === request) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const repository = new ReadingRepository();
      const result = await localPassages(
        repository,
        request.books!,
        lang,
        signal,
      );
      if (!signal.aborted)
        update({ ...result, request, known: searchVocabulary(lang) });
    }
    void load().catch(() => {
      if (!signal.aborted) update({ request, sources: [], incomplete: true });
    });
    return () => controller.abort();
  }, [request, books, active, index, lang]);
  useEffect(() => {
    if (!active || !unfamiliar) return;
    let current = true;
    void refreshKnownVocabulary(lang).then(() => {
      if (current)
        update((old) =>
          old?.request === request
            ? { ...old, known: searchVocabulary(lang) }
            : old,
        );
    });
    return () => {
      current = false;
    };
  }, [request, lang, unfamiliar, active]);
  const ready = index?.request === request ? index : undefined;
  const hints = useMemo(
    () => definitionHints(ready?.meanings, query),
    [ready, query],
  );
  const results = useMemo(
    () =>
      !active || !ready
        ? []
        : ready.sources.flatMap((source) => {
            if (unfamiliar && !ready.known) return [];
            const known = {
              has(word: string) {
                return (
                  !!ready.known &&
                  Object.hasOwn(ready.known, word) &&
                  ready.known[word] === "known"
                );
              },
            };
            return searchPassages(
              source.lines,
              query,
              unfamiliar ? known : undefined,
              hints,
            ).map((line) => ({ source, line }));
          }),
    [active, ready, query, unfamiliar, hints],
  );
  const term = searchKey(query);
  function matchesReading(word: string) {
    if (readings?.lookup !== lookup) return false;
    return readings.words
      .get(word)
      ?.some((reading) => searchKey(reading).includes(term));
  }
  return {
    results,
    matchesReading,
    pending: active && !ready,
    incomplete: active && ready?.incomplete,
    classified:
      !!ready?.known &&
      ready.sources.some((s) => s.lines.some((line) => line.baseForms.length)),
    retry: () => reload((n) => n + 1),
  };
}
