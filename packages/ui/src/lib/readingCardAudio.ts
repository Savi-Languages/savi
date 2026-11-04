import type { ReadingSentence, ReadingWord } from "./reading";

function valid(start?: number, end?: number) {
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start! >= 0 &&
    end! > start!
  );
}
/**
 * Use aligned speech only. When a word has no timing, label the sentence
 * fallback explicitly.
 */
export function readingCardAudio(
  sentence: ReadingSentence,
  word: ReadingWord | undefined,
  cardType: "word" | "sentence",
) {
  if (
    cardType === "word" &&
    word &&
    valid(word.startMs, word.endMs) &&
    (sentence.startMs === undefined || word.startMs! >= sentence.startMs) &&
    (sentence.endMs === undefined || word.endMs! <= sentence.endMs)
  ) {
    return {
      kind: "word" as const,
      startMs: word.startMs!,
      endMs: word.endMs!,
    };
  }
  return valid(sentence.startMs, sentence.endMs)
    ? {
        kind: "sentence" as const,
        startMs: sentence.startMs!,
        endMs: sentence.endMs!,
      }
    : null;
}
