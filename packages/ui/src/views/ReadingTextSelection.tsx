import { ToolRow } from "./ToolRow";
import ReadingDialog from "./ReadingDialog";
import "../coast/selection.css";
import { useMemo, useRef, useState } from "react";
import type { ReadingWord } from "../lib/reading";
import type { ReadingToken } from "../lib/readingStudy";
import { readingSelectedText } from "../lib/readingTextSelection";
import LoadingLabel from "./LoadingLabel";
import SelectionMeaning, { type SelectionResult } from "./SelectionMeaning";

export default function ReadingTextSelection({
  text,
  lang,
  tokens,
  words,
  token,
  onSelect,
  onTranslate,
}: {
  text: string;
  lang: string;
  tokens: ReadingToken[];
  words?: ReadingWord[];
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
  const end = Math.min(chars.length, (page + 1) * 80);
  const [open, setOpen] = useState(false);
  const selected = open
    ? readingSelectedText(text, range[0], range[1], tokens, words)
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
    <>
      <ToolRow
        icon="captions"
        title={token ? "Choose a word or phrase" : "Select a phrase"}
        select={() => setOpen(true)}
      />
      {open && (
        <ReadingDialog
          surface="selection"
          title="Select a phrase"
          onClose={() => setOpen(false)}
          footer={
            <button
              className="coast-sheet-done"
              disabled={!selected}
              onClick={() => {
                if (selected) {
                  setOpen(false);
                  onSelect(selected);
                }
              }}
            >
              Study selected text
            </button>
          }
        >
          <div className="coast-selection">
            <p className="reading-small" role="status">
              {anchor === null
                ? "Tap the first character, then the last. " +
                  "A single tap works for one character."
                : "Tap the other end of the range, or tap again to clear."}
            </p>
            <div
              className="reading-character-grid"
              role="group"
              aria-label="Passage characters"
              lang={lang}
            >
              {chars.slice(page * 80, end).map((char, index) => {
                const at = page * 80 + index;
                const label = char.trim() || "space";
                return (
                  <button
                    key={at}
                    aria-label={`Character ${at + 1}: ${label}`}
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
                  {page * 80 + 1}–{end} / {chars.length}
                </span>
                <button
                  disabled={(page + 1) * 80 >= chars.length}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Later characters
                </button>
              </div>
            )}
            <div className="coast-range-preview">
              <span>Selection</span>

              <strong>
                {chars.slice(range[0], range[1]).join("") || "None"}
              </strong>
              {!selected && (
                <p className="reading-small">
                  Choose 1–80 characters containing text.
                </p>
              )}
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
            </div>
          </div>
        </ReadingDialog>
      )}
    </>
  );
}
