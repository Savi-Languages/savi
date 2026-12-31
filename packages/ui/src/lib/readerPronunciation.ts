import {
  hiraganaReading,
  readingNote,
  uniqueReading,
} from "@savi/shared/japanese-reading";
import { matchesLanguage } from "./languageTag";
import type { ReadingToken } from "./readingStudy";
import type { DictResponse } from "./types";

export { readingNote, uniqueReading };

export type WordOccurrence = {
  text: string;
  reading?: string;
  offset: number;
};

// Saved cards are keyed by headword. Only use their pronunciation and
// teaching material if they also match the selection in the current line.
export function matchesCardReading(
  item: { lineText: string; focus: string },
  selected: WordOccurrence,
  readings: readonly Element[] = [],
) {
  const { text, reading, offset } = selected;
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    !item.lineText.startsWith(text, offset)
  )
    return false;
  // Inflected forms have a separate dictionary label. The reader hides
  // headword pronunciation in that case, while retaining lemma examples.
  if (text !== item.focus || !/\p{Script=Han}/u.test(text)) return true;
  if (!reading?.trim()) return false;
  const expected = hiraganaReading(reading.trim());
  return (
    readings.length > 0 &&
    readings.every(
      (el) => hiraganaReading(el.textContent?.trim() ?? "") === expected,
    )
  );
}

export function verifiedReading(
  token?: ReadingToken,
  dictionary?: DictResponse,
) {
  if (!token) return;
  if (token.reading?.trim() && !token.expressionBase)
    return hiraganaReading(token.reading.trim());
  // A dictionary form can have a different ending from the word on screen.
  if (
    dictionary?.term !== token.text ||
    !matchesLanguage(dictionary.lang, "ja")
  )
    return;
  return uniqueReading(token.text, dictionary.entries);
}

export function pronunciationAnswer(
  question: string,
  word: string,
  reading: string,
  hasHistory: boolean,
) {
  if (!word || !reading) return;
  const q = question
    .trim()
    .replace(/["“”「」]/gu, "")
    .replace(/[?.!？。]+$/u, "")
    .replace(/\s+/gu, " ");
  const explicit = q.includes(word);
  const normalized = q.replaceAll(word, "the selected word").toLowerCase();
  const ref = "(it|this|that|this word|this phrase|the selected word)";
  const where = "(?: here| in this (?:line|sentence|passage))?";
  const direct = new RegExp(
    "^(?:how is " +
      ref +
      " (?:read|pronounced)|" +
      "how (?:do i|do you|should i|can i) (?:read|pronounce) " +
      ref +
      ")" +
      where +
      "$",
  );
  if (!direct.test(normalized)) return;
  if (hasHistory && !explicit && !normalized.includes("selected word")) return;
  const note = readingNote(word, reading);
  return [word + " is read " + reading + ".", note].filter(Boolean).join(" ");
}
