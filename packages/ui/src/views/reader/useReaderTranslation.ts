import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/instances";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../../lib/readingRepository";
import { ReadingStudyCache } from "../../lib/readingStudyCache";
import { SubtitleTranslationLoader } from "../../lib/subtitleTranslation";

export function useReaderTranslation(
  repository: ReadingRepository,
  documentId: string,
) {
  const translationKey =
    "savi.reading.english-subtitle:" + repository.scope + ":" + documentId;
  const [showEnglish, setShowEnglish] = useState(() => {
    try {
      return localStorage.getItem(translationKey) === "true";
    } catch {
      return false;
    }
  });
  const translateRef = useRef(showEnglish);
  useEffect(() => {
    translateRef.current = showEnglish;
    try {
      localStorage.setItem(translationKey, String(showEnglish));
    } catch {
      // The switch still controls translations for this session.
    }
    return () => {
      translateRef.current = false;
    };
  }, [translationKey, showEnglish]);
  const translationLoader = useMemo(
    () =>
      new SubtitleTranslationLoader(
        new ReadingStudyCache(repository),
        async (text, target, source) => {
          const check = () => {
            if (
              !translateRef.current ||
              readingAccountScope() !== repository.scope
            )
              throw Error("Reading translation is no longer active.");
          };
          check();
          const result = await api.translate(text, target, source);
          check();
          return result;
        },
      ),
    [repository],
  );
  return { showEnglish, setShowEnglish, translationLoader };
}
