import { useEffect, useRef, useState } from "react";
import {
  loadReviewCard,
  reviewCardPrompt,
  regenerateReviewCard,
  type RichReviewCard,
} from "../lib/reviewCard";
import type { WatchReviewItem } from "../lib/watchReview";
import ReviewLoadingIndicator from "./ReviewLoadingIndicator";
export default function ReviewPromptEditor({
  item,
  card,
  onRegenerated,
  disabled = false,
  onBusyChange,
}: {
  item: WatchReviewItem;
  card: RichReviewCard;
  onRegenerated: (card: RichReviewCard) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(card.instructions ?? "");
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState(card.promptStatus);
  const [dirty, setDirty] = useState(false);
  const [activity, setActivity] = useState<
    "preparing" | "generating" | "regenerating" | null
  >(null);
  const busy = activity !== null;
  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function load(reset = false) {
    setActivity("preparing");
    setError("");
    setMessage("");
    try {
      const result =
        !reset && card.prompt ? card : await reviewCardPrompt(item, reset);
      if (!result.prompt)
        throw Error("A prompt could not be prepared. Try again.");
      if (alive.current) {
        setDraft(reset ? "" : (result.instructions ?? ""));
        setPrompt(result.prompt);
        setStatus(result.promptStatus);
        setDirty(false);
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setActivity(null);
    }
  }
  async function preview() {
    setActivity("preparing");
    setError("");
    try {
      const result = await reviewCardPrompt(item, true, draft);
      if (!result.prompt) throw Error("Preview unavailable. Try again.");
      if (alive.current) {
        setPrompt(result.prompt);
        setStatus("prepared");
        setDirty(false);
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setActivity(null);
    }
  }
  async function regenerate(instructions = draft) {
    setActivity("regenerating");
    setError("");
    setMessage("");
    try {
      const result = await regenerateReviewCard(item, instructions);
      if (alive.current) {
        onRegenerated(result);
        setPrompt(result.prompt ?? "");
        setStatus("sent");
        setDirty(false);
        setMessage(
          "Explanation updated. Preferences and the exact prompt are saved " +
            "with this card on this device.",
        );
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setActivity(null);
    }
  }
  async function generateDefault() {
    setActivity("generating");
    setError("");
    setMessage("");
    try {
      // First generation deliberately uses the ephemeral/default route. It
      // must not persist a Savi revision that can shadow an Anki card created
      // later for this sentence. Persistence is reserved for the learner's
      // explicit teaching-preference regeneration above.
      const result = await loadReviewCard(item, true);
      if (!result.enriched) throw Error("AI could not generate valid details.");
      if (alive.current) {
        onRegenerated(result);
        setPrompt(result.prompt ?? "");
        setStatus(result.promptStatus);
        setDirty(false);
        setMessage(
          "Explanation generated. Open teaching preferences to customize " +
            "and save a revision.",
        );
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setActivity(null);
    }
  }
  return (
    <div className="mb-3 rounded-xl border border-border p-3 text-sm">
      <button
        type="button"
        disabled={disabled || busy}
        className={
          "flex w-full items-center justify-between gap-3 text-accent " +
          "disabled:opacity-50"
        }
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open && !prompt) void load();
        }}
      >
        <span className="min-w-0 text-left">
          AI prompt &amp; teaching preferences
        </span>
        <span className="shrink-0 whitespace-nowrap">
          {open ? "Collapse ▴" : "Expand ▾"}
        </span>
      </button>
      {!open && card.source === "savi" && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() =>
            void (card.enriched
              ? regenerate(card.instructions ?? "")
              : generateDefault())
          }
          className={
            "mt-3 w-full rounded-lg bg-accent px-4 py-3 font-medium " +
            "text-accent-ink disabled:opacity-50 sm:w-auto"
          }
        >
          {busy
            ? "Working…"
            : card.enriched
              ? "Regenerate explanation with AI"
              : "Generate explanation with AI"}
        </button>
      )}
      {busy && (
        <ReviewLoadingIndicator
          label={
            activity === "generating"
              ? "AI is generating your explanation…"
              : activity === "regenerating"
                ? "AI is regenerating your explanation…"
                : "Preparing your prompt…"
          }
        />
      )}
      {error && (
        <p role="alert" className="mt-3 text-red-300">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-3 text-accent">
          {message}
        </p>
      )}
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-muted">
            The word, dictionary data, subtitle context, and JSON output format
            are locked. Customize how the AI teaches this card below.
          </p>
          <label className="block font-medium">
            Teaching preferences{" "}
            <span className="font-normal text-muted">(editable)</span>
            <textarea
              aria-label="Teaching preferences"
              rows={4}
              disabled={busy}
              value={draft}
              maxLength={8000}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder={
                "For example: use simpler English, focus on grammar, or keep " +
                "explanations shorter."
              }
              onChange={(e) => {
                setDraft(e.target.value);
                setDirty(true);
                setMessage("");
              }}
              className={
                "mt-2 w-full rounded-lg border border-border bg-surface-2 " +
                "p-3 text-base leading-relaxed"
              }
            />
          </label>
          <p className="text-xs text-muted">
            Applies to this card’s AI details. Leave blank for Savi’s defaults.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy || !prompt}
              onClick={() => void regenerate()}
              className={
                "rounded-lg bg-accent px-4 py-2 font-medium text-accent-ink " +
                "disabled:opacity-50"
              }
            >
              {busy ? "Working…" : "Regenerate explanation"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void load(true)}
              className="rounded-lg border border-border px-3 py-2"
            >
              Reset preferences
            </button>
          </div>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer font-medium">
              Full AI prompt · read-only
            </summary>
            <p className="my-2 text-muted">
              {dirty
                ? "Preferences changed. Update the preview to see the new " +
                  "full prompt."
                : status === "sent"
                  ? "Exact user-message prompt used for this explanation."
                  : "Prepared prompt for the next generation. Older " +
                    "explanations may not have their original prompt " +
                    "recorded."}
            </p>
            <p className="mb-2 text-xs text-muted">
              Episode context is an AI summary of the saved subtitle transcript,
              not an official synopsis. Nearby dialogue takes priority over this
              approximate summary.
            </p>
            <textarea
              aria-label="Full AI prompt"
              readOnly
              rows={14}
              value={prompt}
              className={
                "w-full rounded-lg border border-border bg-surface-2 p-3 " +
                "font-mono text-base leading-relaxed"
              }
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void preview()}
              className="mt-2 text-accent"
            >
              Update prompt preview
            </button>
          </details>
        </div>
      )}
    </div>
  );
}
