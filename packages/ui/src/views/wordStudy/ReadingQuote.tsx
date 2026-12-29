import { useMemo } from "react";
import type { ReadingToken } from "../../lib/readingStudy";

export function ReadingQuote({
  lang,
  tokens,
  token,
  selectionStart,
  onSelect,
}: {
  lang: string;
  tokens: ReadingToken[];
  token?: ReadingToken;
  selectionStart: number;
  onSelect: (token: ReadingToken) => void;
}) {
  const tokenOffsets = useMemo(() => {
    let offset = 0;
    return tokens.map((word) => {
      const start = offset;
      offset += word.text.length;
      return start;
    });
  }, [tokens]);
  const quoteText = (word: ReadingToken, i: number) => {
    if (!token)
      return word.reading && /\p{Script=Han}/u.test(word.text) ? (
        <ruby>
          {word.text}
          <rt>{word.reading}</rt>
        </ruby>
      ) : (
        word.text
      );
    const from = Math.max(0, selectionStart - tokenOffsets[i]);
    const to = Math.min(
      word.text.length,
      selectionStart + token.text.length - tokenOffsets[i],
    );
    if (to <= from) return word.text;
    return (
      <>
        {word.text.slice(0, from)}
        <span className="reading-selected-word">
          {word.text.slice(from, to)}
        </span>
        {word.text.slice(to)}
      </>
    );
  };
  return (
    <p lang={lang} className="reading-quote">
      {tokens.map((word, i) =>
        word.lemma ? (
          <button
            key={i}
            className="reading-word"
            aria-label={
              word.text +
              (word.reading ? ` (${word.reading})` : "") +
              ": look up"
            }
            onClick={() =>
              onSelect({
                ...word,
                textOffset: tokenOffsets[i],
                exactLookup: true,
              })
            }
          >
            {quoteText(word, i)}
          </button>
        ) : (
          <span key={i}>{quoteText(word, i)}</span>
        ),
      )}
    </p>
  );
}
