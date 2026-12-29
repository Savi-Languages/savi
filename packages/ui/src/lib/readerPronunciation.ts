import { hiraganaReading } from "./readingFurigana";
import { matchesLanguage } from "./languageTag";
import type { ReadingToken } from "./readingStudy";
import type { DictResponse } from "./types";

// A lookup can return several entries for the same spelling. The first
// entry alone cannot establish which reading the speaker used.
export function uniqueReading(
  surface: string,
  entries: readonly { readings: string[]; kanji?: string[] }[],
) {
  const readings = new Set<string>();
  for (const entry of entries) {
    if (entry.kanji?.length && !entry.kanji.includes(surface)) continue;
    for (const raw of entry.readings) {
      const reading = hiraganaReading(raw.trim());
      if (reading) readings.add(reading);
      if (readings.size > 1) return;
    }
  }
  if (readings.size === 1) return [...readings][0];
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
