import { useEffect, useRef, useState } from "react";
import { matchesLanguage } from "../../lib/languageTag";
import type { ReadingStudyCache } from "../../lib/readingStudyCache";
import type { WatchReviewItem } from "../../lib/watchReview";
import {
  loadReviewCard,
  MissingCloudCardRoute,
  type RichReviewCard,
} from "../../lib/reviewCard";
import {
  loadWordExamples,
  needsPassageExplanation,
  type WordExamples,
} from "../../lib/wordExamples";

function passageExamples(
  item: WatchReviewItem,
  studyCache: ReadingStudyCache | undefined,
  studyContext: string,
) {
  const key = JSON.stringify([
    item.episodeId,
    item.lang,
    item.focus,
    item.lineText,
    studyContext || item.context,
  ]);
  const load = () => loadWordExamples(item, studyContext);
  return studyCache ? studyCache.examples(key, load) : load();
}

export function useReviewCard(
  item: WatchReviewItem,
  kanjiFirst: boolean,
  studyCache: ReadingStudyCache | undefined,
  studyContext: string,
) {
  const [card, setCard] = useState<RichReviewCard | null>(null);
  const [wordExamples, setWordExamples] = useState<WordExamples | null>(null);
  const [chatFallback, setChatFallback] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [enriching, setEnriching] = useState(false);
  const [generationError, setGenerationError] = useState("");
  const generation = useRef(0);
  const generating = useRef(false);
  const contextKey = JSON.stringify(item.context ?? []);
  useEffect(() => {
    let alive = true;
    ++generation.current;
    generating.current = false;
    setCard(null);
    setWordExamples(null);
    setChatFallback(false);
    setError("");
    setEnriching(false);
    setGenerationError("");
    if (!matchesLanguage(item.lang, "ja")) {
      setError("Rich card details are currently available for Japanese.");
      return;
    }
    async function loadPassageDetails() {
      setChatFallback(true);
      try {
        const result = await passageExamples(item, studyCache, studyContext);
        if (alive) setWordExamples(result);
      } catch {
        if (alive) setError("Couldn’t load AI examples and explanation.");
      }
    }
    loadReviewCard(item)
      .then((r) => {
        if (!alive) return;
        setCard(r);
        if (
          r.source === "savi" &&
          !r.instructions?.trim() &&
          needsPassageExplanation(item, studyContext)
        )
          void loadPassageDetails();
        else if (kanjiFirst && r.source === "savi" && !r.enriched)
          void generateDetails();
      })
      .catch(async (failure) => {
        if (!alive) return;
        if (kanjiFirst && failure instanceof MissingCloudCardRoute) {
          await loadPassageDetails();
          return;
        }
        if (alive)
          setError(
            "Extra card details could not load. You can still rate this item.",
          );
      });
    return () => {
      alive = false;
      ++generation.current;
    };
  }, [
    item.id,
    item.focus,
    item.lineText,
    item.episodeId,
    item.lang,
    contextKey,
    studyCache,
    studyContext,
    kanjiFirst,
    attempt,
  ]);
  async function generateDetails() {
    if (generating.current) return;
    const requestGeneration = generation.current;
    generating.current = true;
    setEnriching(true);
    setGenerationError("");
    try {
      const result = await loadReviewCard(item, true);
      if (requestGeneration !== generation.current) return;
      if (!result.enriched) throw Error("No AI details returned");
      setCard(result);
    } catch {
      if (requestGeneration === generation.current)
        setGenerationError(
          "AI could not generate these details. Your dictionary details are " +
            "still available.",
        );
    } finally {
      if (requestGeneration === generation.current) {
        generating.current = false;
        setEnriching(false);
      }
    }
  }

  return {
    card,
    wordExamples,
    chatFallback,
    error,
    enriching,
    generationError,
    generateDetails,
    retry: () => setAttempt((n) => n + 1),
    accept(next: RichReviewCard) {
      setGenerationError("");
      setCard(next);
    },
  };
}
