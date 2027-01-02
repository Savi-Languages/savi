import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import ImmersionStudio from "./ImmersionStudio";
import ChatPage from "./chat/ChatPage";
import VocabularySetup from "./VocabularySetup";
import { goBack, navigate, useRoute } from "../lib/navigation";
import { useAppLang } from "../lib/appLang";
import { useEffect, useRef, useState } from "react";
import { accountScope } from "../lib/accountSubject";
import { api } from "../lib/instances";
import WatchingReview from "./WatchingReview";
import ReviewView from "./ReviewView";
import UrgencyCurve from "./UrgencyCurve";
export default function ReviewPage() {
  const lang = useAppLang();
  const route = useRoute();
  const open = route.page === "review" ? route.section : undefined;

  const [chosen, setChosen] = useState<string>();
  const [promptScope, prompt] = useState<string>();
  const [legacyHost, setLegacyHost] = useState<string>();
  const downloadFor = useRef<string | undefined>(undefined);
  const host = api.baseUrl;
  const scope = JSON.stringify([host, accountScope(api.token), lang]);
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
  if (open === "immersion")
    return <ImmersionStudio key={lang} onBack={goBack} />;
  if (open === "chat" || open === "scene-history")
    return (
      <ChatPage
        historyOnly={open === "scene-history"}
        key={lang}
        lang={lang}
        onBack={goBack}
      />
    );
  if (open === "episodes")
    return (
      <WatchingReview
        key={lang}
        initialShow={chosen}
        onBack={goBack}
        downloadForSession={!!host && downloadFor.current === scope}
      />
    );

  function browseEpisodes(download = false) {
    prompt(undefined);
    setChosen(undefined);
    downloadFor.current = download ? scope : undefined;
    navigate({ page: "review", section: "episodes" });
  }
  return (
    <>
      <ReviewView
        key={lang}
        downloadReviews={host && api.token ? () => prompt(scope) : undefined}
        chooseShow={(name) => {
          downloadFor.current = undefined;
          setChosen(name);
          navigate({ page: "review", section: "episodes" });
        }}
        embedded
        onBack={open === "flashcards" ? goBack : undefined}
        episodeChoice={
          <button
            className="review-episode-choice"
            aria-label="Review by episode · All shows"
            onClick={() => {
              if (host && host === legacyHost) prompt(scope);
              else browseEpisodes();
            }}
          >
            <span>
              All shows
              {host && legacyHost === host && (
                <small className="block text-muted">
                  Download saved reviews to browse by show.
                </small>
              )}
            </span>
            <Icon name="forward" size={17} />
          </button>
        }
        belowSetup={() => (
          <>
            {lang === "ja" && <VocabularySetup welcome />}
            <UrgencyCurve lang={lang} mode="comprehension" />
          </>
        )}
      />
      {host && promptScope === scope && (
        <ReadingDialog
          title="Download saved reviews"
          onClose={() => prompt(undefined)}
          footer={
            <button
              className="coast-sheet-done"
              onClick={() => browseEpisodes(true)}
            >
              <Icon name="download" size={18} />
              Download saved reviews
            </button>
          }
        >
          <p>
            Browse offline until you leave the episode list. Saving answers
            needs a connection.
          </p>
        </ReadingDialog>
      )}
    </>
  );
}
