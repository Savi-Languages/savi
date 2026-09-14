import { useState, type ReactNode } from "react";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import ImmersionStudio from "./ImmersionStudio";
import WatchingReview from "./WatchingReview";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";

type ReviewOptionId = "watching" | "words" | "immersion";

/** Inline SVG in the AppShell style (24-grid, 1.8 stroke, `currentColor`)
 *  rather than emoji — the three webviews we ship on each render emoji with a
 *  different font, so a glyph that reads as an icon on one is a coloured blob
 *  on another. */
function OptionIcon({ option }: { option: ReviewOptionId }): ReactNode {
  const common = {
    width: 24,
    height: 24,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (option) {
    case "watching":
      // Captions: an episode is reviewed through its subtitle lines.
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M7 12h2M12 12h5M7 15.5h6M16 15.5h1" />
        </svg>
      );
    case "words":
      // A stack of cards.
      return (
        <svg {...common}>
          <rect x="3" y="8" width="15" height="12" rx="2" />
          <path d="M7 5h13a1 1 0 0 1 1 1v10" />
          <path d="M7 12h7M7 15.5h4" />
        </svg>
      );
    case "immersion":
      // Audio waveform: familiar audio kept within earshot.
      return (
        <svg {...common}>
          <path d="M3 10v4M7 6v12M11 9v6M15 3v18M19 8v8" />
        </svg>
      );
  }
}

/** One card style for every review option: icon, title + description, and a
 *  trailing chevron, with the accent edge reserved for hover. */
function ReviewOption({
  option,
  title,
  description,
  onClick,
}: {
  option: ReviewOptionId;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center gap-4 rounded-card border border-border bg-surface p-4 text-left transition-colors hover:border-accent hover:bg-surface-2"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-dim text-accent">
          <OptionIcon option={option} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-text">{title}</span>
          <span className="block text-sm text-muted">{description}</span>
        </span>
        <span className="text-xl text-muted" aria-hidden>
          ›
        </span>
      </button>
    </li>
  );
}

/** Review options: contextual watching review and the existing word scheduler. */
export default function ReviewPage() {
  const lang = useAppLang();
  const [open, setOpen] = useState<"menu" | ReviewOptionId>("menu");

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
        <ReviewOption
          option="watching"
          title="Review by episode"
          description="Choose an episode and practice its saved words, expressions, and subtitle moments."
          onClick={() => setOpen("watching")}
        />
        <ReviewOption
          option="words"
          title="Flashcards"
          description="Anki-style flashcards over the words you've met, scheduled by urgency."
          onClick={() => setOpen("words")}
        />
        <ReviewOption
          option="immersion"
          title="Keep the language close"
          description="Familiar audio, scene search, connected watching, and optional speaking practice."
          onClick={() => setOpen("immersion")}
        />
      </ul>
    </div>
  );
}
