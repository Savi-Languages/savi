import { useEffect, useMemo, useState } from "react";
import { readingContext, sentenceTranslation } from "../../lib/readerAssistant";
import type { ReadingStudyCache } from "../../lib/readingStudyCache";
import { isReadingAccount, type StudyProps } from "./model";

export function useStudyTranslation(
  {
    item,
    sentence,
    passages,
    selection,
    preferences,
    contextReady = true,
  }: Pick<
    StudyProps,
    | "item"
    | "sentence"
    | "passages"
    | "selection"
    | "preferences"
    | "contextReady"
  >,
  target: string,
  scope: string,
  studyCache: ReadingStudyCache | undefined,
) {
  const { index, token } = selection;
  const [showTranslation, setShowTranslation] = useState<string | null>(null);
  const translate =
    showTranslation === target ||
    (showTranslation !== `${target}:hidden` &&
      !!token &&
      preferences.sentenceTranslation);
  const [retryTranslation, setRetryTranslation] = useState(0);
  const [translationFailed, setTranslationFailed] = useState(false);
  const nearby = passages ? "" : (item.context ?? []).join("\n");
  const context = useMemo(
    () =>
      passages
        ? readingContext(passages, index, preferences.fullStudyContext === true)
        : nearby,
    [passages, index, preferences.fullStudyContext, nearby],
  );
  const input = useMemo(
    () => ({
      lang: item.lang,
      sentence: sentence.text,
      context,
    }),
    [item.lang, sentence.text, context],
  );
  const [translation, setTranslation] = useState("");
  // A range lookup can finish before the translation at the top of the
  // sheet. Both use this same request, including a saved offline result.
  const loadTranslation = useMemo(() => {
    if (!contextReady) return;
    const key = (version: number) =>
      JSON.stringify([
        `contextual-translation-v${version}`,
        item.episodeId,
        index,
        input,
      ]);
    const cacheKey = key(4);
    let pending: Promise<string> | undefined;
    const load = async () => {
      const cached = await studyCache?.translation(input.lang, "en", cacheKey);
      if (!isReadingAccount(scope)) throw Error("Account changed.");
      if (cached) return cached;
      if (!context.replace("[SELECTED LINE]", "").trim()) {
        const legacy = await studyCache?.translation(
          input.lang,
          "en",
          input.sentence,
        );
        if (!isReadingAccount(scope)) throw Error("Account changed.");
        if (legacy) return legacy;
      }
      let text: string;
      try {
        text = await sentenceTranslation(scope, input);
      } catch (error) {
        if (!isReadingAccount(scope)) throw error;
        // Retain older device-only study material when the service is offline.
        // An online visit will refresh it using the separated subtitle context.
        const previous = await studyCache?.translation(
          input.lang,
          "en",
          key(3),
        );
        if (!isReadingAccount(scope) || !previous) throw error;
        return previous;
      }
      if (!isReadingAccount(scope)) throw Error("Account changed.");
      await studyCache
        ?.saveTranslation(input.lang, "en", cacheKey, text)
        .catch(() => false);
      if (!isReadingAccount(scope)) throw Error("Account changed.");
      return text;
    };
    return (retry = false) => {
      if (!pending || retry) pending = load();
      return pending;
    };
  }, [studyCache, input, item.episodeId, index, scope, context, contextReady]);
  useEffect(() => {
    let alive = true;
    setTranslation("");
    setTranslationFailed(false);
    if (!translate) return;
    void loadTranslation?.(retryTranslation > 0).then(
      (text) => {
        if (alive) setTranslation(text);
      },
      () => {
        if (alive && isReadingAccount(scope)) setTranslationFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [loadTranslation, retryTranslation, translate]);
  return {
    input,
    translation,
    translate,
    loadTranslation,
    translationFailed,
    toggleTranslation: () =>
      setShowTranslation(translate ? `${target}:hidden` : target),
    retryTranslation: () => setRetryTranslation((n) => n + 1),
  };
}
