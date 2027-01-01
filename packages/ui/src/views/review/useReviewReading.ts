import { useCallback, useEffect, useState } from "react";
import { matchesLanguage } from "../../lib/languageTag";
import type { WordOccurrence } from "../../lib/readerPronunciation";

// undefined keeps the ordinary card. null withholds reading-specific
// details until the learner chooses between repeated spellings.
export function useReviewReading(
  lang: string,
  revealed: boolean,
  cardId: string,
  focus: string,
  line: string,
) {
  const [picked, setPicked] = useState<{
    key: string;
    word: WordOccurrence;
  }>();
  const key = JSON.stringify([lang, cardId, focus, line]);
  const enabled = revealed && !!focus && matchesLanguage(lang, "ja");
  const select = useCallback(
    (word?: WordOccurrence) => {
      setPicked(word?.text === focus ? { key, word } : undefined);
    },
    [key, focus],
  );
  useEffect(() => {
    if (!enabled) setPicked(undefined);
  }, [enabled]);
  const repeated = enabled && line.indexOf(focus) !== line.lastIndexOf(focus);
  const selection =
    enabled && picked?.key === key ? picked.word : repeated ? null : undefined;
  return { selection, select: enabled ? select : undefined };
}
