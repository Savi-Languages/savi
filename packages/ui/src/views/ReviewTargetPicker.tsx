import { useEffect, useId, useRef, useState } from "react";
import { studyApi } from "../lib/studyApi";
import { hasReviewTiming } from "../lib/spotifySource";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
type Target = { quote: string; focus: string };
export default function ReviewTargetPicker({
  item,
  onAdded,
}: {
  item: WatchReviewItem;
  onAdded: (items: WatchReviewItem[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const [choices, setChoices] = useState<Target[]>([]);
  const [selected, setSelected] = useState<Target[]>([]);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const alive = useRef(true);
  const saveLabel =
    selected.length === 1 ? "Save 1 target" : `Save ${selected.length} targets`;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    let current = true;
    const daemonApi = studyApi();
    daemonApi
      .fetchRaw(`${daemonApi.baseUrl}/v2/tokenize`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${daemonApi.token ?? ""}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ lang: item.lang, text: item.lineText }),
      })
      .then(async (r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((r) => {
        if (!current) return;
        const seen = new Set<string>();
        setChoices(
          (r.tokens ?? [])
            .filter(
              (t: any) =>
                typeof t.text === "string" &&
                typeof t.lemma === "string" &&
                t.text.trim() &&
                item.lineText.includes(t.text) &&
                t.lemma !== item.focus &&
                t.text !== item.focus &&
                !seen.has(t.lemma) &&
                seen.add(t.lemma),
            )
            .map((t: any) => ({ quote: t.text, focus: t.lemma })),
        );
      })
      .catch(() => {
        if (current)
          setMessage(
            "Word suggestions are unavailable. You can still enter an " +
              "expression from the subtitle.",
          );
      });
    return () => {
      current = false;
    };
  }, [open, item.id, item.lang, item.lineText, item.focus]);
  function toggle(target: Target) {
    setError("");
    setMessage("");
    setSelected((old) =>
      old.some((t) => t.focus === target.focus)
        ? old.filter((t) => t.focus !== target.focus)
        : old.length < 8
          ? [...old, target]
          : old,
    );
  }
  function selectPhrase() {
    const quote = phrase.trim();
    if (!quote || !item.lineText.includes(quote)) {
      setError("Use the exact word or expression shown in the subtitle.");
      return;
    }
    if (quote === item.focus) {
      setError("That is already the current learning target.");
      return;
    }
    if (selected.length >= 8 && !selected.some((t) => t.focus === quote)) {
      setError("Select up to eight targets at a time.");
      return;
    }
    const target = { quote, focus: quote };
    setChoices((old) =>
      old.some((t) => t.focus === quote) ? old : [...old, target],
    );
    setSelected((old) =>
      old.some((t) => t.focus === quote) ? old : [...old, target],
    );
    setPhrase("");
    setError("");
  }
  async function save() {
    if (busy || !selected.length) return;
    setBusy(true);
    setError("");
    try {
      const result = await watchReviewRequest<{ items: WatchReviewItem[] }>(
        `/${encodeURIComponent(item.id)}/targets`,
        "POST",
        { targets: selected },
      );
      if (alive.current) {
        onAdded(result.items);
        setSelected([]);
        setMessage(
          "Saved to this episode. Only ready targets join the current " +
            "session.",
        );
      }
    } catch {
      if (alive.current)
        setError(
          "Could not save those targets. Your selection is kept; try again.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className="space-y-3">
      <button
        type="button"
        className={
          "flex w-full items-center justify-between gap-3 rounded-lg py-1 " +
          "text-left text-sm text-accent focus-visible:outline " +
          "focus-visible:outline-2 focus-visible:outline-accent"
        }
        aria-label="Other words I don’t know"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        <span>Other words I don’t know</span>
        <span
          className={
            "inline-flex shrink-0 items-center gap-2 rounded-lg border " +
            "border-border bg-surface-2 px-3 py-2 font-medium"
          }
        >
          {open ? "Collapse" : "Expand"}
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            fill="none"
            className={
              `h-4 w-4 transition-transform ` + `${open ? "rotate-180" : ""}`
            }
          >
            <path
              d="m5 7.5 5 5 5-5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {open && (
        <div
          id={panelId}
          className="space-y-3 rounded-xl border border-border p-4"
        >
          <p className="text-sm text-muted">
            Select every unfamiliar part. Each gets a separate review with this
            sentence{hasReviewTiming(item) ? " and audio" : ""}. Up to eight at
            a time.
          </p>
          <div className="flex flex-wrap gap-2">
            {choices.map((target) => (
              <button
                key={target.focus}
                type="button"
                role="checkbox"
                aria-checked={selected.some((t) => t.focus === target.focus)}
                disabled={busy}
                onClick={() => toggle(target)}
                className={`rounded-lg border px-3 py-2 ${
                  selected.some((t) => t.focus === target.focus)
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-border bg-surface-2"
                }`}
              >
                {target.quote}
              </button>
            ))}
          </div>
          <label className="block text-sm">
            Another word or expression
            <input
              className={
                "mt-1 w-full rounded-lg border border-border bg-surface-2 " +
                "p-2 text-base"
              }
              value={phrase}
              disabled={busy}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder="Copy an exact phrase from the subtitle"
            />
          </label>
          <button
            type="button"
            className="text-sm text-accent"
            disabled={busy || !phrase.trim()}
            onClick={selectPhrase}
          >
            Select expression
          </button>
          {error && (
            <p role="alert" className="text-sm text-red-300">
              {error}
            </p>
          )}
          {message && (
            <p role="status" className="text-sm text-muted">
              {message}
            </p>
          )}
          <button
            type="button"
            className={
              "block rounded-lg bg-accent px-4 py-2 font-medium " +
              "text-accent-ink disabled:opacity-50"
            }
            disabled={busy || !selected.length}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : saveLabel}
          </button>
        </div>
      )}
    </section>
  );
}
