import { useState } from "react";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import ImmersionStudio from "./ImmersionStudio";
import WatchingReview from "./WatchingReview";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";

/** Review options: contextual watching review and the existing word scheduler. */
export default function ReviewPage() {
  const lang = useAppLang();
  const [open, setOpen] = useState<"menu" | "words" | "watching" | "immersion">(
    "menu",
  );

  if (open === "immersion")
    return <ImmersionStudio onBack={() => setOpen("menu")} />;

  if (open === "watching")
    return <WatchingReview onBack={() => setOpen("menu")} />;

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
            onClick={() => setOpen("watching")}
            className="flex w-full flex-col gap-2 rounded-card border border-accent bg-surface p-4 text-left"
          >
            <span className="text-[15px] font-medium text-text">
              From your watching
            </span>
            <span className="text-sm text-muted">
              Useful expressions, brush-ups, and subtitle lines you paused over.
              Review with episode context.
            </span>
          </button>
        </li>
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
              <span className="block text-[15px] font-medium text-text">
                Flashcards
              </span>
              <span className="block text-sm text-muted">
                Anki-style flashcards over the words you've met, scheduled by
                urgency.
              </span>
            </span>
            <span className="text-xl text-muted" aria-hidden>
              ›
            </span>
          </button>
        </li>
        <li>
          <button
            className="flex w-full flex-col gap-2 rounded-card border border-border bg-surface p-4 text-left"
            onClick={() => setOpen("immersion")}
          >
            <span className="text-[15px] font-medium text-text">
              Keep the language close
            </span>
            <span className="text-sm text-muted">
              Familiar audio, scene search, connected watching, and optional
              speaking practice.
            </span>
          </button>
        </li>
      </ul>
    </div>
  );
}
