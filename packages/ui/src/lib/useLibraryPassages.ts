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
  const [readings, setReadings] = useState(new Map<string, string[]>());
  useEffect(() => {
    if (!items?.length || !lang.startsWith("ja")) return;
    let current = true;
    const cache = new ReadingStudyCache(new ReadingRepository());
    const terms = [...new Set(items.map((i) => i.focus).filter(Boolean))];
    void Promise.all(
      terms.map(async (term) => {
        const dict = await cache.dictionary(lang, term);
        return [term, dict?.entries.flatMap((e) => e.readings) ?? []] as const;
      }),
    ).then(
      (rows) => {
        if (current) setReadings(new Map(rows));
      },
      () => {
        if (current) setReadings(new Map());
      },
    );
    return () => {
      current = false;
    };
  }, [lang, items]);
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
    if (!unfamiliar || !lang.startsWith("ja")) return;
    let current = true;
    void refreshKnownVocabulary().then(() => {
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
  }, [request, lang, unfamiliar]);
  const ready = index?.request === request ? index : undefined;
  // For Japanese, a missing account snapshot is not proof that a
  // companion's vocabulary belongs to this signed-in learner.
  const needsProfile = /^ja(-|$)/i.test(lang);
  const hints = useMemo(
    () => definitionHints(ready?.meanings, query),
    [ready, query],
  );
  const results = useMemo(
    () =>
      !active || !ready
        ? []
        : ready.sources.flatMap((source) => {
            if (unfamiliar && !ready.known && (needsProfile || !source.known))
              return [];
            const known = {
              has(word: string) {
                if (ready.known)
                  return (
                    Object.hasOwn(ready.known, word) &&
                    ready.known[word] === "known"
                  );
                return source.known?.has(word) ?? false;
              },
            };
            return searchPassages(
              source.lines,
              query,
              unfamiliar ? known : undefined,
              hints,
            ).map((line) => ({ source, line }));
          }),
    [active, ready, query, unfamiliar, hints, needsProfile],
  );
  const term = searchKey(query);
  function matchesReading(word: string) {
    return readings
      .get(word)
      ?.some((reading) => searchKey(reading).includes(term));
  }
  return {
    results,
    matchesReading,
    pending: active && !ready,
    incomplete: active && ready?.incomplete,
    classified:
      !!ready &&
      ready.sources.some(
        (s) =>
          (ready.known || (!needsProfile && s.known)) &&
          s.lines.some((line) => line.baseForms.length),
      ),
    retry: () => reload((n) => n + 1),
  };
}
