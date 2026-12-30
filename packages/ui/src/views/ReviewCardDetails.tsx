import { EpisodeCardDetails } from "./review/EpisodeCardDetails";
import type { ReadingStudyCache } from "../lib/readingStudyCache";
import LoadingLabel from "./LoadingLabel";
import ReviewPromptEditor from "./ReviewPromptEditor";
import { matchesLanguage } from "../lib/languageTag";
import OfflineKanjiDetails from "./OfflineKanjiDetails";
import ReviewLoadingIndicator from "./ReviewLoadingIndicator";
import { useState } from "react";
import { useCardSections } from "./review/useCardSections";
import {
  cardSections,
  type CardDisplay,
  type CardSection,
} from "../lib/reviewCard";
import type { WatchReviewItem } from "../lib/watchReview";
import { ExplanationDisclosure, ReviewExamples } from "./review/ReviewExamples";
import { ReviewSection } from "./review/ReviewSection";
import { useReviewCard } from "./review/useReviewCard";
import { useCardScreenshot } from "./review/useCardScreenshot";
export { safeCardNode } from "./review/cardMarkup";
export { CardDisplayOptions } from "./review/CardDisplayOptions";

export default function ReviewCardDetails({
  item,
  display,
  kanjiFirst = false,
  episodeCard = false,
  insideSheet = false,
  onDisplayChange,
  onStudyNotes,
  studyCache,
  studyContext = "",
}: {
  item: WatchReviewItem;
  display: CardDisplay;
  kanjiFirst?: boolean;
  episodeCard?: boolean;
  insideSheet?: boolean;
  onDisplayChange?: (value: CardDisplay) => void;
  onStudyNotes?: (text: string) => void;
  studyCache?: ReadingStudyCache;
  studyContext?: string;
}) {
  const [detailId, showDetail] = useState<string | null>(null);
  const screenshot = useCardScreenshot(item.id, display.screenshot);
  const [editing, setEditing] = useState(false);
  const {
    card,
    wordExamples,
    chatFallback,
    error,
    enriching,
    generationError,
    generateDetails,
    retry,
    accept,
  } = useReviewCard(item, kanjiFirst, studyCache, studyContext);
  const sections = useCardSections(
    card?.html,
    wordExamples,
    chatFallback,
    onStudyNotes,
  );
  const retryButton = (
    <button className="text-accent" onClick={retry}>
      Retry details
    </button>
  );
  const passageDetails =
    chatFallback &&
    (wordExamples ? (
      <ReviewExamples wordExamples={wordExamples} />
    ) : error ? (
      <p role="status">
        {error} {retryButton}
      </p>
    ) : (
      <ReviewLoadingIndicator label={"Loading AI examples and explanation…"} />
    ));
  if (chatFallback && !card)
    return (
      <div className="space-y-4 border-t border-border pt-4">
        <ExplanationDisclosure>{passageDetails}</ExplanationDisclosure>
        {display.kanji && <OfflineKanjiDetails term={item.focus} />}
      </div>
    );
  if (error && !chatFallback)
    return (
      <>
        {display.kanji && matchesLanguage(item.lang, "ja") && (
          <OfflineKanjiDetails term={item.focus} />
        )}
        <div role="status" className="text-sm text-muted">
          {kanjiFirst && matchesLanguage(item.lang, "ja")
            ? "Online card details are unavailable."
            : error}{" "}
          {retryButton}
        </div>
      </>
    );
  if (!card)
    return (
      <ReviewLoadingIndicator
        label={"Loading saved card and dictionary details…"}
      />
    );
  const visibleSections = (Object.keys(cardSections) as CardSection[]).filter(
    (k) => display[k] || (k === "meaning" && !item.meaning && !onStudyNotes),
  );
  const renderSection = (key: CardSection) => {
    if (chatFallback && (key === "examples" || key === "context")) return null;
    return (
      <ReviewSection
        key={key}
        section={key}
        card={card}
        elements={sections[key] ?? []}
        focus={item.focus}
        screenshot={screenshot}
      />
    );
  };
  const inline: CardSection[] = kanjiFirst
    ? ["kanji"]
    : ["reading", "meaning", "kanji"];
  const reading = sections.reading?.[0]?.textContent?.trim();
  const useFollowUp = episodeCard || insideSheet;
  const extraDetails = (
    <div className="space-y-4">
      {passageDetails}
      {!chatFallback && display.context && !onStudyNotes && !useFollowUp && (
        <ReviewPromptEditor
          key={item.id}
          item={item}
          card={card}
          onRegenerated={accept}
          disabled={enriching}
          onBusyChange={setEditing}
        />
      )}
      {!chatFallback && (card.source === "anki" || card.enriched) && (
        <p className="text-xs text-muted">
          {card.source === "anki"
            ? "From your imported Anki card"
            : "Dictionary readings and kanji · AI-generated explanations"}
        </p>
      )}
      {card.source === "savi" &&
        !card.enriched &&
        (useFollowUp || !display.context) && (
          <button
            type="button"
            disabled={enriching || editing}
            onClick={() => void generateDetails()}
            className="coast-generate-details"
          >
            {enriching ? (
              <LoadingLabel>Generating AI details…</LoadingLabel>
            ) : generationError ? (
              "Retry AI details"
            ) : (
              "Generate AI details"
            )}
          </button>
        )}
      {enriching && (
        <ReviewLoadingIndicator
          label={"AI is generating your explanation… You can keep reviewing."}
        />
      )}
      {generationError && (
        <p role="alert" className="text-sm text-danger">
          {generationError}
        </p>
      )}
      {visibleSections
        .filter(
          (key) => !inline.includes(key) && !(episodeCard && key === "pitch"),
        )
        .map(renderSection)}
    </div>
  );
  return (
    <div
      data-episode-details={episodeCard || undefined}
      className="space-y-4 border-t border-border pt-4"
    >
      {inline.filter((key) => visibleSections.includes(key)).map(renderSection)}
      {kanjiFirst ? (
        <ExplanationDisclosure>{extraDetails}</ExplanationDisclosure>
      ) : episodeCard ? (
        <EpisodeCardDetails
          item={item}
          reading={reading}
          display={display}
          onDisplayChange={onDisplayChange}
          open={detailId === item.id}
          onOpen={() => showDetail(item.id)}
          onClose={() => showDetail(null)}
          pitch={display.pitch && renderSection("pitch")}
        >
          {extraDetails}
        </EpisodeCardDetails>
      ) : insideSheet ? (
        extraDetails
      ) : (
        <ExplanationDisclosure key={item.id}>
          {extraDetails}
        </ExplanationDisclosure>
      )}
    </div>
  );
}
