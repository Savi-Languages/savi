import { useState } from "react";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import ImmersionStudio from "./ImmersionStudio";
import WatchingReview from "./WatchingReview";
import ChatPage from "./chat/ChatPage";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";
import Icon, { type IconName } from "./Icon";

type ReviewOptionId = "watching" | "words" | "immersion" | "chat";

const OPTION_ICONS: Record<ReviewOptionId, IconName> = {
  watching: "captions",
  words: "cards",
  immersion: "waveform",
  chat: "speech",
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
        className={
          "flex w-full items-center gap-4 rounded-card border border-border " +
          "bg-surface p-4 text-left transition-colors hover:border-accent " +
          "hover:bg-surface-2"
        }
      >
        <span
          className={
            "flex h-10 w-10 shrink-0 items-center justify-center " +
            "rounded-full " +
            "bg-accent-dim text-accent"
          }
        >
          <Icon name={OPTION_ICONS[option]} size={24} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-text">
            {title}
          </span>
          <span className="block text-sm text-muted">{description}</span>
        </span>
        <span className="text-xl text-muted" aria-hidden>
          ›
        </span>
      </button>
    </li>
  );
}

/**
 * Review options: contextual watching review and the existing word scheduler.
 */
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
  if (open === "chat") {
    return <ChatPage lang={lang} onBack={() => setOpen("menu")} />;
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Review" subtitle="Deliberate practice" />

      <UrgencyCurve lang={lang} mode="comprehension" />

      <ul className="flex flex-col gap-3">
        <ReviewOption
          option="watching"
          title="Review by episode"
          description={
            "Choose an episode and practice its saved words, expressions, " +
            "and subtitle moments."
          }
          onClick={() => setOpen("watching")}
        />
        <ReviewOption
          option="words"
          title="Flashcards"
          description={
            "Anki-style flashcards over the words you've met, scheduled by " +
            "urgency."
          }
          onClick={() => setOpen("words")}
        />
        <ReviewOption
          option="immersion"
          title="Keep the language close"
          description={
            "Familiar audio, scene search, connected watching, and optional " +
            "speaking practice."
          }
          onClick={() => setOpen("immersion")}
        />
        <ReviewOption
          option="chat"
          title="Situation practice"
          description={
            "Talk your way through a scene built from the words you owe " +
            "review on."
          }
          onClick={() => setOpen("chat")}
        />
      </ul>
    </div>
  );
}
