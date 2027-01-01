import { useEffect, useMemo } from "react";
import {
  matchesCardReading,
  type WordOccurrence,
} from "../../lib/readerPronunciation";
import { splitCardSections } from "../../lib/reviewCard";
import type { WordExamples } from "../../lib/wordExamples";

export function useCardSections(
  html: string | undefined,
  focus: string,
  lineText: string,
  selection: WordOccurrence | null | undefined,
  onStudyNotes: ((text: string) => void) | undefined,
  wordExamples: WordExamples | null,
  chatFallback: boolean,
) {
  const parsed = useMemo(() => {
    const sections = html ? splitCardSections(html) : {};
    // The word dialog already translates the source line with its transcript.
    if (onStudyNotes)
      for (const el of sections.context ?? [])
        el.querySelector(".ctx-translation")?.remove();
    return sections;
  }, [html, onStudyNotes]);
  const unmatched =
    selection === null ||
    !!(
      selection &&
      html !== undefined &&
      !matchesCardReading({ focus, lineText }, selection, parsed.reading)
    );
  useEffect(() => {
    if (!onStudyNotes) return;
    if (unmatched) {
      onStudyNotes("");
      return;
    }
    const notes = [...(parsed.context ?? []), ...(parsed.examples ?? [])];
    onStudyNotes(
      wordExamples
        ? JSON.stringify(wordExamples)
        : chatFallback
          ? ""
          : notes.map((el) => el.textContent).join(" "),
    );
  }, [parsed, wordExamples, onStudyNotes, chatFallback, unmatched]);
  // Keep the card and question sheet usable when the saved pronunciation
  // doesn't apply to the selected word.
  const sections: typeof parsed = unmatched
    ? { kanji: parsed.kanji, meaning: parsed.meaning }
    : parsed;
  const reading =
    selection === undefined
      ? parsed.reading?.[0]?.textContent?.trim()
      : selection?.reading;
  return { sections, reading, unmatched };
}
