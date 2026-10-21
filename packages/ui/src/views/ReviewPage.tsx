import { useState } from "react";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import WatchingReview from "./WatchingReview";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";
import Icon, { type IconName } from "./Icon";
import TodayReview from "./TodayReview";
import TodayCardDisplayOptions from "./TodayCardDisplayOptions";
import { readTodayCardDisplay, saveTodayCardDisplay } from "../lib/todayCardDisplay";
import { todayScope } from "../lib/todayReviewClient";

type ReviewOptionId = "today" | "watching" | "words";

const OPTION_ICONS: Record<ReviewOptionId, IconName> = {
  today: "cards",
  watching: "captions",
  words: "cards",
};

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
          <Icon name={OPTION_ICONS[option]} size={24} />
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

  if (open === "today") return <TodayReview onBack={() => setOpen("menu")} onMode={setOpen} />;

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
          option="today"
          title="Today · Preview"
          description="Try shared cards and one queue for vocabulary and due episode items. Your review history is preserved."
          onClick={() => setOpen("today")}
        />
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
      </ul>
      <ReviewSettings key={todayScope()} lang={lang} />
    </div>
  );
}

function ReviewSettings({ lang }: { lang: string }) {
  const scope = todayScope();
  const [display, setDisplay] = useState(() => readTodayCardDisplay(scope ?? ""));
  if (!scope) return null;
  return <section aria-label="Review settings" className="space-y-3">
    <h2 className="flex items-center gap-2 text-sm font-medium text-muted"><Icon name="settings" size={16} />Review settings</h2>
    <TodayCardDisplayOptions value={display} richDetails={lang === "ja"} onChange={value => {
      setDisplay(value); saveTodayCardDisplay(scope, value);
    }} />
  </section>;
}
