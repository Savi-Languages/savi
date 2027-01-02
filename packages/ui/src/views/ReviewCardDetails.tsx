import type { EpisodeAudio } from "./review/useWatchingReviewPlayback";
import { EpisodeCardDetails } from "./review/EpisodeCardDetails";
import type { ReadingStudyCache } from "../lib/readingStudyCache";
import LoadingLabel from "./LoadingLabel";
import ReviewPromptEditor from "./ReviewPromptEditor";
import { matchesLanguage } from "../lib/languageTag";
import OfflineKanjiDetails from "./OfflineKanjiDetails";
import ReviewLoadingIndicator from "./ReviewLoadingIndicator";
import { type ReactNode, useState } from "react";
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
  episodeAudio,
  sentenceMeaning,
  renderPassage,
  insideSheet = false,
  headingReading,
  onDisplayChange,
  onStudyNotes,
  studyCache,
  studyContext = "",
}: {
  item: WatchReviewItem;
  display: CardDisplay;
  kanjiFirst?: boolean;
  episodeCard?: boolean;
  episodeAudio?: EpisodeAudio;
  sentenceMeaning?: ReactNode;
  renderPassage?: (gloss?: string) => ReactNode;
  insideSheet?: boolean;
  headingReading?: string;
  onDisplayChange?: (value: CardDisplay) => void;
  onStudyNotes?: (text: string) => void;
  studyCache?: ReadingStudyCache;
  studyContext?: string;
}) {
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
  if (chatFallback && !card && !episodeCard)
    return (
      <div className="space-y-4 border-t border-border pt-4">
        <ExplanationDisclosure>{passageDetails}</ExplanationDisclosure>
        {display.kanji && <OfflineKanjiDetails term={item.focus} />}
      </div>
    );
  if (error && !chatFallback && !episodeCard)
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
  if (!card && !episodeCard)
    return (
      <ReviewLoadingIndicator
        label={"Loading saved card and dictionary details…"}
      />
    );
  const savedMeaning = episodeCard && display.meaning && item.meaning && (
    <section
      key="meaning"
      data-card-section="meaning"
      aria-label={cardSections.meaning}
    >
      <p>{item.meaning}</p>
    </section>
  );
  const saved = item.meaning?.trim();
  const selectedSense =
    !!saved &&
    sections.meaning?.some((el) =>
      Array.from(el.querySelectorAll(".gloss")).some(
        (node) => node.textContent?.trim() === saved,
      ),
    );
  const passage = renderPassage?.(
    display.meaning && saved && !selectedSense && sections.meaning?.length
      ? item.meaning
      : undefined,
  );
  const visibleSections = (Object.keys(cardSections) as CardSection[]).filter(
    (k) => display[k] || (k === "meaning" && !item.meaning && !onStudyNotes),
  );
  const renderSection = (key: CardSection) => {
    if (chatFallback && (key === "examples" || key === "context")) return null;
    if (!card) {
      if (key === "meaning") return savedMeaning;
      if (key === "kanji" && error && matchesLanguage(item.lang, "ja"))
        return <OfflineKanjiDetails key={key} term={item.focus} />;
      return null;
    }
    if (key === "meaning" && !sections.meaning?.length) return savedMeaning;
    if (
      key === "reading" &&
      headingReading &&
      sections.reading?.length === 1 &&
      sections.reading[0].textContent?.trim() === headingReading.trim()
    )
      return null;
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
  const extraDetails = !card ? (
    passageDetails ||
    (error ? (
      <p role="status">
        {error} {retryButton}
      </p>
    ) : (
      <ReviewLoadingIndicator
        label={"Loading saved card and dictionary details…"}
      />
    ))
  ) : (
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
  if (episodeCard) {
    const meaning =
      visibleSections.includes("meaning") && renderSection("meaning");
    const kanji = display.kanji && renderSection("kanji");
    return (
      <div data-episode-details="">
        {display.reading && renderSection("reading")}
        {selectedSense ? savedMeaning : meaning}
        {passage}
        <EpisodeCardDetails
          key={JSON.stringify([
            item.episodeId,
            item.id,
            item.lang,
            item.focus,
            item.lineText,
          ])}
          item={item}
          audio={episodeAudio}
          translation={sentenceMeaning}
          reading={reading}
          display={display}
          onDisplayChange={onDisplayChange}
        >
          {meaning}
          {display.pitch && renderSection("pitch")}
          {extraDetails}
          {kanji}
        </EpisodeCardDetails>
        {kanji}
        {!card && extraDetails}
      </div>
    );
  }
  return (
    <div className="space-y-4 border-t border-border pt-4">
      {inline.filter((key) => visibleSections.includes(key)).map(renderSection)}
      {insideSheet && !kanjiFirst ? (
        extraDetails
      ) : (
        <ExplanationDisclosure key={item.id}>
          {extraDetails}
        </ExplanationDisclosure>
      )}
    </div>
  );
}
