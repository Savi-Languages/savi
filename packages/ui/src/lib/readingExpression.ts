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
