import { readingExpression } from "./readingExpression";
import type { ReadingToken } from "./readingStudy";

/**
 * Character indexes are code points; source offsets remain UTF-16 for exact
 * text/audio matching.
 */
export function readingSelectedText(
  text: string,
  start: number,
  end: number,
  tokens: ReadingToken[],
): ReadingToken | null {
  const chars = [...text];
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > chars.length ||
    end <= start ||
    end - start > 80
  )
    return null;
  const selected = chars.slice(start, end).join("");
  if (!selected.trim()) return null;
  const offset = chars.slice(0, start).join("").length;
  let cursor = 0;
  const original = tokens.find((token) => {
    const at = cursor;
    cursor += token.text.length;
    return at === offset && token.text === selected;
  });
  return {
    ...(original ?? readingExpression(selected, offset, tokens)),
    characterSelection: original ? "word" : "range",
    textOffset: offset,
    exactLookup: true,
  };
}
