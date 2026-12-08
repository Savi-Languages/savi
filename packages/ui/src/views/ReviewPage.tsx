import { goBack, navigate, useRoute } from "../lib/navigation";
import type { ReviewSection } from "../lib/navigation";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import ImmersionStudio from "./ImmersionStudio";
import WatchingReview from "./WatchingReview";
import ChatPage from "./chat/ChatPage";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";
import Icon, { type IconName } from "./Icon";

const OPTION_ICONS: Record<ReviewSection, IconName> = {
  episodes: "captions",
  flashcards: "cards",
  immersion: "waveform",
  chat: "speech",
};

/** One card style for every review option: icon, title + description, and a
 *  trailing chevron, with the accent edge reserved for hover. */
function ReviewOption({
  option,
  title,
  description,
}: {
  option: ReviewSection;
  title: string;
  description: string;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => navigate({ page: "review", section: option })}
        className={
          "flex w-full items-center gap-3 px-4 py-3 text-left " +
          "transition-colors hover:bg-surface-2 focus-visible:bg-surface-2"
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
  const route = useRoute();
  const open = route.page === "review" ? route.section : undefined;

  if (open === "immersion") return <ImmersionStudio onBack={goBack} />;

  if (open === "episodes") return <WatchingReview key={lang} onBack={goBack} />;

  if (open === "flashcards") {
    return <ReviewView key={lang} embedded onBack={goBack} />;
  }
  if (open === "chat") {
    return <ChatPage lang={lang} onBack={goBack} />;
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Review" />
      <ul
        className={
          "divide-y divide-border overflow-hidden rounded-card " +
          "border border-border bg-surface"
        }
      >
        <ReviewOption
          option="episodes"
          title="Review by episode"
          description="Practice words and lines from a saved episode."
        />
        <ReviewOption
          option="flashcards"
          title="Flashcards"
          description="Review words due today."
        />
        <ReviewOption
          option="immersion"
          title="Immersion practice"
          description="Find a scene to listen to or speak along with."
        />
        <ReviewOption
          option="chat"
          title="Situation practice"
          description="Use your review words in a conversation."
        />
      </ul>
      <UrgencyCurve lang={lang} mode="comprehension" />
    </div>
  );
}
