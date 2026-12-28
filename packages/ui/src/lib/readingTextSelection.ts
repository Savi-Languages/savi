import { importedReadingTokens, readingExpression } from "./readingExpression";
import type { ReadingWord } from "./reading";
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
  words?: ReadingWord[],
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
  const result = original ?? readingExpression(selected, offset, tokens);
  // Dictionary analysis can split an imported word while the selected text
  // still matches its complete original range.
  const source =
    result.startMs === undefined && words?.length
      ? readingExpression(selected, offset, importedReadingTokens(text, words))
      : undefined;
  return {
    ...result,
    ...(source?.startMs !== undefined
      ? { startMs: source.startMs, endMs: source.endMs }
      : {}),
    textOffset: offset,
    characterSelection: original ? "word" : "range",
    exactLookup: true,
  };
}
