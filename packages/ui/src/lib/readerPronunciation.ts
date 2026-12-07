import { hiraganaReading } from "./readingFurigana";
import type { ReadingToken } from "./readingStudy";
import type { DictResponse } from "./types";

export function verifiedReading(
  token?: ReadingToken,
  dictionary?: DictResponse,
) {
  if (!token) return;
  if (token.reading && !token.expressionBase)
    return hiraganaReading(token.reading);
  // A dictionary form can have a different ending from the word on screen.
  if (dictionary?.term !== token.text) return;
  const readings = new Set(
    dictionary.entries.flatMap((entry) =>
      entry.readings.filter(Boolean).map(hiraganaReading),
    ),
  );
  if (readings.size === 1) return [...readings][0];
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
  return `${word} is read ${reading}.`;
}
