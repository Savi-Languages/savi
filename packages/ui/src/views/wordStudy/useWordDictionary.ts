import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api";
import { matchesLanguage } from "../../lib/languageTag";
import { learnerKey, observe } from "../../lib/localEvidence";
import { offlineReadingDictionary } from "../../lib/offlineReadingDictionary";
import { readerDictionary } from "../../lib/readerDictionary";
import { verifiedReading } from "../../lib/readerPronunciation";
import { readingExpression } from "../../lib/readingExpression";
import type { ReadingStudyCache } from "../../lib/readingStudyCache";
import type { DictResponse } from "../../lib/types";
import { isReadingAccount, type StudyProps } from "./model";

export function useWordDictionary(
  {
    item,
    cardEpisodeId,
    sentence,
    selection,
    tokens,
    onSelect,
    repository,
  }: Pick<
    StudyProps,
    | "item"
    | "cardEpisodeId"
    | "sentence"
    | "selection"
    | "tokens"
    | "onSelect"
    | "repository"
  >,
  definitions: Map<string, DictResponse>,
  studyCache: ReadingStudyCache | undefined,
) {
  const { token } = selection;
  const cardItem = cardEpisodeId ? { ...item, episodeId: cardEpisodeId } : item;
  const isJapanese = matchesLanguage(item.lang, "ja");
  const interacted = useRef(false);
  const [dictionarySaved, setDictionarySaved] = useState(false);
  const [dictionaryOffline, setDictionaryOffline] = useState(false);
  const [dictionaryError, setDictionaryError] = useState("");
  const [lookupRevision, setLookupRevision] = useState(0);
  const word = token?.lemma ?? token?.text ?? "";
  const [dictionary, setDictionary] = useState<DictResponse | null>(
    () => definitions.get(word) ?? null,
  );
  useEffect(() => {
    if (
      !isJapanese ||
      !word ||
      !dictionary?.entries.length ||
      token?.characterSelection === "range"
    )
      return;
    const owner = learnerKey();
    const timer = setTimeout(() => {
      if (!document.hidden) observe(owner, [word], "reading", "lookup");
    }, 1500);
    return () => clearTimeout(timer);
  }, [word, dictionary, isJapanese, token?.characterSelection]);
  useEffect(() => {
    let alive = true;
    setDictionaryError("");
    setDictionarySaved(false);
    setDictionaryOffline(false);
    if (token) {
      void (async () => {
        const stored = await studyCache?.dictionary(item.lang, word);
        const cached = stored ?? definitions.get(word);
        if (!alive) return;
        if (cached) {
          definitions.set(word, cached);
          setDictionary(cached);
          setDictionarySaved(!!stored);
        }
        if (
          isJapanese &&
          token.textOffset !== undefined &&
          !token.exactLookup
        ) {
          const match = await offlineReadingDictionary
            .longest(sentence.text.slice(token.textOffset))
            .catch(() => null);
          if (!alive || (repository && !isReadingAccount(repository.scope)))
            return;
          if (
            !interacted.current &&
            match &&
            match.term.startsWith(token.text) &&
            match.term.length > token.text.length
          ) {
            onSelect({
              ...readingExpression(match.term, token.textOffset, tokens),
              expressionBase: token,
              reading: verifiedReading({ text: match.term }, match),
            });
            return;
          }
        }
        if (cached && !lookupRevision) return;
        const offline = await offlineReadingDictionary
          .lookup(item.lang, word)
          .catch(() => null);
        if (!alive) return;
        if (offline?.entries.length) {
          definitions.set(word, offline);
          setDictionary(offline);
          setDictionaryOffline(true);
          void studyCache
            ?.saveDictionary(item.lang, word, offline)
            .catch(() => {
              // The local dictionary result is already visible.
            });
          if (!lookupRevision) return;
        }
        let result: DictResponse;
        try {
          result = await readerDictionary(cardItem, word);
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 404) throw e;
          result = { lang: item.lang, term: word, entries: [] };
        }
        if (!alive || (repository && !isReadingAccount(repository.scope)))
          return;
        // Finish the device write before presenting a newly fetched result.
        // A navigation immediately after reading it can then reopen it offline.
        const saved = await studyCache
          ?.saveDictionary(item.lang, word, result)
          .catch(() => false);
        if (!alive || (repository && !isReadingAccount(repository.scope)))
          return;
        definitions.set(word, result);
        setDictionary(result);
        setDictionarySaved(!!saved);
        setDictionaryOffline(false);
      })().catch((error) => {
        if (alive)
          setDictionaryError(
            error instanceof Error
              ? error.message
              : "Check your connection and retry.",
          );
      });
    }
    return () => {
      alive = false;
    };
  }, [item.lang, token, lookupRevision, studyCache]);
  const noteInteraction = () => {
    interacted.current = true;
  };
  return {
    cardItem,
    isJapanese,
    word,
    dictionary,
    dictionarySaved,
    dictionaryOffline,
    dictionaryError,
    setDictionarySaved,
    retryDictionary: () => setLookupRevision((n) => n + 1),
    noteInteraction,
  };
}
