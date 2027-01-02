import { type ReactNode } from "react";
import { saveCardDisplay, type CardDisplay } from "../../lib/reviewCard";
import type { WatchReviewItem } from "../../lib/watchReview";
import LoadingLabel from "../LoadingLabel";
import ReviewCardDetails from "../ReviewCardDetails";
import { useLineMeaning } from "../ReviewLineMeaning";
import ReviewSentence from "../ReviewSentence";
import type { WatchingTranslation } from "./useWatchingReviewSession";
import type { EpisodeAudio } from "./useWatchingReviewPlayback";

function translatedAnswer(result: WatchingTranslation, retry: () => void) {
  if (!result) return null;
  if (result.status === "ready")
    return (
      <div>
        <p>{result.text}</p>
        <small className="text-muted">Machine translation</small>
      </div>
    );
  return (
    <p role="status">
      {result.status === "loading" ? (
        <LoadingLabel>Translating…</LoadingLabel>
      ) : (
        <>
          Translation unavailable.{" "}
          <button className="linklike" onClick={retry}>
            Retry translation
          </button>
        </>
      )}
    </p>
  );
}

export default function EpisodeAnswer({
  item,
  display,
  change,
  translation,
  retry,
  audio,
}: {
  item: WatchReviewItem;
  display: CardDisplay;
  change(value: CardDisplay): void;
  translation: WatchingTranslation;
  retry(): void;
  audio: EpisodeAudio;
}) {
  // A saved word gloss and a translation of the whole line are distinct.
  // Resolve the line once so the sheet and the answer agree, even on retry.
  const hasLine = !!item.focus && item.lineText.trim() !== item.focus.trim();
  const line = useLineMeaning({
    line: hasLine ? item.lineText : "",
    lang: item.lang,
    context: item.context,
  });
  const translated = translatedAnswer(translation, retry);
  const meaning: ReactNode = hasLine ? line : translated;
  return (
    <ReviewCardDetails
      item={item}
      display={display}
      onDisplayChange={(value) => {
        change(value);
        saveCardDisplay(value);
      }}
      episodeCard
      episodeAudio={audio}
      sentenceMeaning={meaning}
      renderPassage={(gloss) => (
        <>
          {gloss && <p className="study-saved-gloss">{gloss}</p>}
          {hasLine && !item.meaning && translated}
          {item.lineText.trim() && (
            <div className="study-passage">
              <ReviewSentence
                text={item.lineText}
                lang={item.lang}
                focus={item.focus}
              />
              {meaning}
            </div>
          )}
        </>
      )}
    />
  );
}
