import type { ReadingWord } from "./reading";
import type { ReadingToken } from "./readingStudy";

export function readingExpression(
  text: string,
  offset: number,
  tokens: ReadingToken[],
): ReadingToken {
  let cursor = 0;
  const covered = tokens.filter((token) => {
    const start = cursor;
    cursor += token.text.length;
    return start >= offset && cursor <= offset + text.length;
  });
  const timed =
    covered.length > 0 &&
    covered.map((t) => t.text).join("") === text &&
    covered.every(
      (t, i) =>
        Number.isFinite(t.startMs) &&
        Number.isFinite(t.endMs) &&
        t.endMs! > t.startMs! &&
        (!i || t.startMs! >= covered[i - 1].endMs!),
    );
  return {
    text,
    lemma: text,
    textOffset: offset,
    reportable: false,
    ...(timed
      ? {
          startMs: covered[0].startMs,
          endMs: covered[covered.length - 1].endMs,
        }
      : {}),
  };
}

// Preserve source offsets in gaps between timed words. The reader also
// segments those gaps for dictionary taps, but selection needs only the text.
export function importedReadingTokens(
  text: string,
  words: ReadingWord[],
  gap: (value: string) => ReadingToken[] = (text) => [{ text }],
): ReadingToken[] {
  const out: ReadingToken[] = [];
  let cursor = 0;
  for (const word of words) {
    const at = text.indexOf(word.text, cursor);
    if (at < 0) continue;
    if (at > cursor) out.push(...gap(text.slice(cursor, at)));
    out.push({ ...word, lemma: word.text });
    cursor = at + word.text.length;
  }
  if (cursor < text.length) out.push(...gap(text.slice(cursor)));
  return out;
}
