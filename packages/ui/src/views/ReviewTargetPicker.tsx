import { studyProgress } from "../lib/studyProgress";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import SubtitleContext from "./SubtitleContext";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useId, useRef, useState } from "react";
import { studyApi } from "../lib/studyApi";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
type Target = { quote: string; focus: string };
export default function ReviewTargetPicker({
  item,
  onAdded,
  existing = [],
  loadSaved,
}: {
  item: WatchReviewItem;
  existing?: string[];
  loadSaved?: (id: string, signal: AbortSignal) => Promise<string[]>;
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
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const saved = new Set([...existing, ...confirmed]);
  const choicesWithSaved = [...choices];
  for (const focus of saved) {
    if (
      focus &&
      item.lineText.includes(focus) &&
      !choices.some((t) => t.focus === focus || t.quote === focus)
    )
      choicesWithSaved.push({ quote: focus, focus });
  }
  const isSaved = (target: Target) =>
    saved.has(target.focus) || saved.has(target.quote);
  const pending = selected.filter((target) => !isSaved(target));
  const saving = useRef(false);
  useEffect(() => {
    if (!open || !loadSaved) return;
    const controller = new AbortController();
    setChecking(true);
    loadSaved(item.id, controller.signal)
      .then((focuses) => {
        if (controller.signal.aborted || !Array.isArray(focuses)) return;
        setConfirmed((prev) => [...new Set([...prev, ...focuses])]);
      })
      .catch(() => {
        // The current episode and successful local saves remain available
        // offline and on servers predating the read endpoint.
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [open, item.id, loadSaved]);
  const alive = useRef(true);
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
        const tokens: Target[] = (r.tokens ?? [])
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
          .map((t: any) => ({ quote: t.text, focus: t.lemma }));
        setChoices((old) => [
          ...tokens,
          ...old.filter((t) => !seen.has(t.focus)),
        ]);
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
    if (isSaved(target)) return;
    setSelected(
      pending.some((t) => t.focus === target.focus)
        ? pending.filter((t) => t.focus !== target.focus)
        : pending.length < 8
          ? [...pending, target]
          : pending,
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
    const target = choices.find((t) => t.quote === quote) ?? {
      quote,
      focus: quote,
    };
    if (isSaved(target)) {
      setError("Already saved for review.");
      return;
    }
    if (pending.length >= 8) {
      setError("Select up to eight words at a time.");
      return;
    }
    setChoices((old) =>
      old.some((t) => t.focus === target.focus) ? old : [...old, target],
    );
    if (!pending.some((t) => t.focus === target.focus))
      setSelected([...pending, target]);
    setPhrase("");
    setError("");
  }
  async function save() {
    if (saving.current || checking || !pending.length) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const progress = studyProgress();
      const result = await watchReviewRequest<{ items: WatchReviewItem[] }>(
        `/${encodeURIComponent(item.id)}/targets`,
        "POST",
        { targets: pending },
      );
      for (const added of result.items) progress.confirm(added);
      if (alive.current) {
        setConfirmed((old) => [
          ...new Set([...old, ...pending.map((t) => t.focus)]),
        ]);
        onAdded(result.items);
        setSelected([]);
        setMessage(
          "Saved to this episode. Each word has its own review schedule.",
        );
      }
    } catch {
      if (alive.current)
        setError(
          "Could not save those targets. Your selection is kept. Try again.",
        );
    } finally {
      saving.current = false;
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
        onClick={() => {
          setMessage("");
          setOpen(true);
        }}
      >
        <span>Other words I don’t know</span>

        <Icon name="chevronRight" size={18} />
      </button>
      {open && (
        <ReadingDialog
          title="Other words"
          onClose={() => setOpen(false)}
          footer={
            <button
              className="coast-sheet-done"
              disabled={busy || checking || !pending.length}
              aria-label={
                busy
                  ? "Saving…"
                  : checking
                    ? "Checking saved words…"
                    : pending.length
                      ? "Add " + pending.length + " to this session"
                      : "Select words to save"
              }
              onClick={() => void save()}
            >
              {busy ? (
                <LoadingLabel>Saving…</LoadingLabel>
              ) : checking ? (
                "Checking saved words…"
              ) : pending.length ? (
                "Save " +
                pending.length +
                (pending.length === 1 ? " word" : " words")
              ) : (
                "Select words to save"
              )}
            </button>
          }
        >
          <div id={panelId} className="more-targets">
            <p>
              {item.textTiming === "untimed"
                ? "Each saved word gets a separate review with this sentence."
                : "Choose up to eight words or phrases from this line."}
            </p>
            <SubtitleContext line={item.lineText} lang={item.lang} focus="" />
            <div className="target-choices">
              {choicesWithSaved.map((target) => {
                const done = isSaved(target);
                const checked =
                  done || pending.some((t) => t.focus === target.focus);
                return (
                  <button
                    key={target.focus}
                    role="checkbox"
                    aria-checked={checked}
                    disabled={busy || done || (!checked && pending.length >= 8)}
                    onClick={() => toggle(target)}
                  >
                    {target.quote}
                    {done && <small>Saved</small>}
                  </button>
                );
              })}
            </div>
            <label>
              An exact phrase
              <span>
                <input
                  aria-label="Another word or expression"
                  value={phrase}
                  disabled={busy}
                  onChange={(e) => setPhrase(e.target.value)}
                  placeholder="Copy from this subtitle"
                />
                <button
                  aria-label="Select expression"
                  disabled={busy || checking || !phrase.trim()}
                  onClick={selectPhrase}
                >
                  +
                </button>
              </span>
            </label>
            {error && <p role="alert">{error}</p>}
            {message && <p role="status">{message}</p>}
          </div>
        </ReadingDialog>
      )}
    </section>
  );
}
