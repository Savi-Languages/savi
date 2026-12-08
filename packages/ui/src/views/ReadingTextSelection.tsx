import { useMemo, useRef, useState } from "react";
import type { ReadingToken } from "../lib/readingStudy";
import { readingSelectedText } from "../lib/readingTextSelection";
import LoadingLabel from "./LoadingLabel";
import SelectionMeaning, { type SelectionResult } from "./SelectionMeaning";

export default function ReadingTextSelection({
  text,
  lang,
  tokens,
  token,
  onSelect,
  onTranslate,
}: {
  text: string;
  lang: string;
  tokens: ReadingToken[];
  token?: ReadingToken;
  onSelect: (token: ReadingToken) => void;
  onTranslate?: (token: ReadingToken) => Promise<SelectionResult>;
}) {
  const chars = useMemo(() => [...text], [text]);
  const initial = [...text.slice(0, token?.textOffset ?? 0)].length;
  const [range, setRange] = useState<[number, number]>([
    initial,
    initial + [...(token?.text ?? chars[initial] ?? "")].length,
  ]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [page, setPage] = useState(Math.floor(initial / 80));
  const [open, setOpen] = useState(false);
  const selected = open
    ? readingSelectedText(text, range[0], range[1], tokens)
    : null;
  const active = useRef(0);
  const [translation, setTranslation] = useState<SelectionResult>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  function choose(index: number) {
    ++active.current;
    setTranslation(undefined);
    setFailed(false);
    setLoading(false);
    if (anchor === null) {
      setAnchor(index);
      setRange([index, index + 1]);
    } else if (anchor === index) {
      setRange([index, index]);
      setAnchor(null);
    } else {
      setRange([Math.min(anchor, index), Math.max(anchor, index) + 1]);
      setAnchor(null);
    }
  }
  return (
    <details
      className="reading-study-disclosure reading-text-selection"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Choose a word or phrase</summary>
      {open && (
        <>
          <p className="reading-small" role="status">
            {anchor === null
              ? "Tap the first character, then the last. " +
                "For one character, tap it once."
              : "Tap the other end of the range, or tap again to clear."}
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
            Selected:{" "}
            <strong>
              {chars.slice(range[0], range[1]).join("") || "None"}
            </strong>
          </p>
          {!selected && (
            <p className="reading-small">
              Choose 1–80 characters containing text.
            </p>
          )}
          <button
            className="reading-primary"
            disabled={!selected}
            onClick={() => selected && onSelect(selected)}
          >
            Study selected text
          </button>
          {onTranslate && (
            <button
              disabled={!selected || loading}
              onClick={async () => {
                if (!selected) return;
                const generation = ++active.current;
                setLoading(true);
                setFailed(false);
                try {
                  const result = await onTranslate(selected);
                  if (generation === active.current) setTranslation(result);
                } catch {
                  if (generation === active.current) setFailed(true);
                } finally {
                  if (generation === active.current) setLoading(false);
                }
              }}
            >
              {loading ? (
                <LoadingLabel>Translating…</LoadingLabel>
              ) : (
                "Translate selection"
              )}
            </button>
          )}
          {failed && (
            <p role="alert">Couldn’t translate this range. Try again.</p>
          )}
          {translation && (
            <div role="status" aria-label="Selection translation">
              <SelectionMeaning {...translation} lang={lang} />
            </div>
          )}
        </>
      )}
    </details>
  );
}
