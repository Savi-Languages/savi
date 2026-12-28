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
  const note = readingNote(word, reading);
  return [word + " is read " + reading + ".", note].filter(Boolean).join(" ");
}

// Use the verified word and its reading together. The written form alone
// cannot choose a pronunciation or a boundary within a compound.
export function readingNote(word: string, reading?: string | null) {
  if (!reading) return;
  const kana = hiraganaReading(reading);
  if (word === "夕暮れ" && kana === "ゆうぐれ")
    return (
      "In 夕暮れ, 暮れ sounds like ぐれ. Compare 暮れ on its own, " +
      "くれ. The first sound changes from く to ぐ in this compound " +
      "(rendaku)."
    );
  if (word === "切符" && kana === "きっぷ")
    return (
      "Say き, hold a silent beat for the small っ, then release " +
      "ぷ. Keep your lips closed during the pause."
    );
  if (word === "明日" && kana === "あした")
    return (
      "Read 明日 as a whole word, あした. The separate meanings " +
      "of 明 (bright) and 日 (day) do not tell you how to split this " +
      "reading. Other contexts can use あす or みょうにち."
    );
}
