import VocabularySetup from "./VocabularySetup";
import { goBack, navigate, useRoute } from "../lib/navigation";
import { useAppLang } from "../lib/appLang";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import WatchingReview from "./WatchingReview";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";
export default function ReviewPage() {
  const lang = useAppLang();
  const route = useRoute();
  const open = route.page === "review" ? route.section : undefined;

  const [legacyHost, setLegacyHost] = useState<string>();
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
          setLegacyHost(
            [404, 405].includes(response.status) ? host : undefined,
          );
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

  return (
    <ReviewView
      key={lang}
      embedded
      onBack={open === "flashcards" ? goBack : undefined}
      episodeChoice={
        <button
          className="review-episode-choice"
          onClick={() => {
            downloadFor.current = legacyHost === host ? host : undefined;
            navigate({ page: "review", section: "episodes" });
          }}
        >
          <span>
            Review by episode
            {host && legacyHost === host && (
              <small className="block text-muted">
                Download saved reviews to browse by show.
              </small>
            )}
          </span>
          <span aria-hidden>›</span>
        </button>
      }
      belowSetup={
        <>
          {lang === "ja" && <VocabularySetup welcome />}
          <UrgencyCurve lang={lang} mode="comprehension" />
        </>
      }
    />
  );
}
