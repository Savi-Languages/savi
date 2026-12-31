import {
  hiraganaReading,
  readingNote,
  uniqueReading,
} from "@savi/shared/japanese-reading";
import { matchesLanguage } from "./languageTag";
import type { ReadingToken } from "./readingStudy";
import type { DictResponse } from "./types";

export { readingNote, uniqueReading };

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
