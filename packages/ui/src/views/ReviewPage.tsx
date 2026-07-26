import { useState } from "react";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";

/** Review (SV-22): the spec wants this page to be a LIST of review options —
 *  "Anki-style word review, situation simulation chat, etc." — headed by the
 *  backlog overview, with the reviewer one level in. Only one option exists
 *  today; the list is the shape the roadmap grows into (conversation practice
 *  is stage 3), and the disabled row is honest about that rather than
 *  pretending the page IS the reviewer. */
export default function ReviewPage() {
  const lang = useAppLang();
  const [open, setOpen] = useState<"menu" | "words">("menu");

  if (open === "words") {
    return <ReviewView embedded onBack={() => setOpen("menu")} />;
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Review" subtitle="Deliberate practice" />

      <UrgencyCurve lang={lang} mode="comprehension" />

      <ul className="flex flex-col gap-3">
        <li>
          <button
            type="button"
            onClick={() => setOpen("words")}
            className="flex w-full items-center gap-4 rounded-card border border-border bg-surface p-4 text-left transition-colors hover:border-accent hover:bg-surface-2"
          >
            <span className="text-2xl" aria-hidden>
              🗂
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium text-text">Word review</span>
              <span className="block text-sm text-muted">
                Anki-style flashcards over the words you've met, scheduled by urgency.
              </span>
            </span>
            <span className="text-xl text-muted" aria-hidden>
              ›
            </span>
          </button>
        </li>
        <li>
          <div className="flex w-full items-center gap-4 rounded-card border border-dashed border-border bg-surface p-4 opacity-60">
            <span className="text-2xl" aria-hidden>
              💬
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium text-text">
                Situation simulation chat
              </span>
              <span className="block text-sm text-muted">
                Practice output in scenarios built from your vocabulary — coming later.
              </span>
            </span>
          </div>
        </li>
      </ul>
    </div>
  );
}
