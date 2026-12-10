import { goBack, navigate, useRoute } from "../lib/navigation";
import type { ReviewSection } from "../lib/navigation";
import { useAppLang } from "../lib/appLang";
import PageHeader from "./PageHeader";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import WatchingReview from "./WatchingReview";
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
  onOpen,
}: {
  option: ReviewSection;
  title: string;
  description: string;
  onOpen?: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => {
          onOpen?.();
          navigate({ page: "review", section: option });
        }}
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

  const [pagedHost, setPagedHost] = useState<string>();
  const downloadFor = useRef<string | undefined>(undefined);
  const host = api.baseUrl;
  useEffect(() => {
    if (open || !host || !api.token) return;
    downloadFor.current = undefined;
    const controller = new AbortController();
    // HEAD checks route support without downloading a single episode or card.
    void api
      .fetchRaw(
        host +
          "/v2/watch-review/episodes?lang=" +
          encodeURIComponent(lang) +
          "&limit=1",
        {
          method: "HEAD",
          signal: controller.signal,
          headers: { authorization: "Bearer " + api.token },
        },
      )
      .then((response) => {
        if (!controller.signal.aborted)
          setPagedHost(response.ok ? host : undefined);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, host, lang]);
  if (open === "episodes")
    return (
      <WatchingReview
        key={lang}
        onBack={goBack}
        downloadOnLegacy={!!host && downloadFor.current === host}
      />
    );

  if (open === "flashcards") {
    return <ReviewView key={lang} embedded onBack={goBack} />;
  }
  // Immersion and situation practice are paused, including saved deep links.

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
          description={
            host && pagedHost !== host
              ? "Download saved reviews to browse by show."
              : "Practice words and lines from a saved episode."
          }
          onOpen={() => {
            downloadFor.current = pagedHost === host ? undefined : host;
          }}
        />
        <ReviewOption
          option="flashcards"
          title="Flashcards"
          description="Review words due today."
        />
      </ul>
      <UrgencyCurve lang={lang} mode="comprehension" />
    </div>
  );
}
