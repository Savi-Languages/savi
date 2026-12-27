import { useMemo, useState } from "react";
import type { ReadingWord } from "../lib/reading";
import type { ReadingToken } from "../lib/readingStudy";
import { readingSelectedText } from "../lib/readingTextSelection";

export default function ReadingTextSelection({
  text,
  lang,
  tokens,
  words,
  token,
  onSelect,
}: {
  text: string;
  lang: string;
  tokens: ReadingToken[];
  words?: ReadingWord[];
  token?: ReadingToken;
  onSelect: (token: ReadingToken) => void;
}) {
  const chars = useMemo(() => [...text], [text]);
  const initial = [...text.slice(0, token?.textOffset ?? 0)].length;
  const [range, setRange] = useState<[number, number]>([
    initial,
    initial + [...(token?.text ?? chars[initial] ?? "")].length,
  ]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [page, setPage] = useState(Math.floor(initial / 80));
  const selected = readingSelectedText(text, range[0], range[1], tokens, words);
  function choose(index: number) {
    if (anchor === null) {
      setAnchor(index);
      setRange([index, index + 1]);
    } else {
      setRange([Math.min(anchor, index), Math.max(anchor, index) + 1]);
      setAnchor(null);
    }
  }
  return (
    <details
      className={
        "reading-study-disclosure reading-text-selection reading-dialog-bottom"
      }
    >
      <summary>Choose a word or phrase</summary>
      <p className="reading-small" role="status">
        {anchor === null
          ? "Tap the first character, then the last. For one character, tap " +
            "it once."
          : "Now tap the last character, or study this character on its own."}
      </p>
      <div
        className="reading-character-grid"
        role="group"
        aria-label="Passage characters"
        lang={lang}
      >
        {chars.slice(page * 80, (page + 1) * 80).map((char, index) => {
          const at = page * 80 + index;
          return (
            <button
              key={at}
              aria-label={`Character ${at + 1}: ${char.trim() || "space"}`}
              aria-pressed={at >= range[0] && at < range[1]}
              onClick={() => choose(at)}
            >
              {char.trim() || "␣"}
            </button>
          );
        })}
      </div>
      {chars.length > 80 && (
        <div className="reading-selection-pages">
          <button disabled={!page} onClick={() => setPage((p) => p - 1)}>
            Earlier characters
          </button>
          <span>
            {page * 80 + 1}–{Math.min(chars.length, (page + 1) * 80)} /{" "}
            {chars.length}
          </span>
          <button
            disabled={(page + 1) * 80 >= chars.length}
            onClick={() => setPage((p) => p + 1)}
          >
            Later characters
          </button>
        </div>
      )}
      <p className="reading-selection-preview">
        Selected: <strong>{chars.slice(range[0], range[1]).join("")}</strong>
      </p>
      {!selected && (
        <p className="reading-small">Choose 1–80 characters containing text.</p>
      )}
      <button
        className="reading-primary"
        disabled={!selected}
        onClick={() => selected && onSelect(selected)}
      >
        Study selected text
      </button>
    </details>
  );
}
