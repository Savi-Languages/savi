import { useEffect, useMemo } from "react";
import { splitCardSections } from "../../lib/reviewCard";
import type { WordExamples } from "../../lib/wordExamples";

export function useCardSections(
  html: string | undefined,
  wordExamples: WordExamples | null,
  chatFallback: boolean,
  onStudyNotes?: (text: string) => void,
) {
  const sections = useMemo(() => {
    const parsed = html === undefined ? {} : splitCardSections(html);
    // The word dialog already translates the source line with its transcript.
    if (onStudyNotes)
      for (const el of parsed.context ?? [])
        el.querySelector(".ctx-translation")?.remove();
    return parsed;
  }, [html, onStudyNotes]);
  useEffect(() => {
    if (!onStudyNotes) return;
    const notes = [...(sections.context ?? []), ...(sections.examples ?? [])];
    onStudyNotes(
      wordExamples
        ? JSON.stringify(wordExamples)
        : chatFallback
          ? ""
          : notes.map((el) => el.textContent).join(" "),
    );
  }, [sections, wordExamples, onStudyNotes, chatFallback]);
  return sections;
}
