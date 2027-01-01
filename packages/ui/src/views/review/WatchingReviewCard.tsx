import { visibleGrades } from "../../lib/gradeDisplay";
import { frontAudioEnabled, saveCardDisplay } from "../../lib/reviewCard";
import { speechAvailable } from "../../lib/speech";
import ReviewLineMeaning from "../ReviewLineMeaning";
import { formatDuration } from "../../lib/format";
import LoadingLabel from "../LoadingLabel";
import { reviewSourceLink, hasReviewTiming } from "../../lib/spotifySource";
import ReviewSentence from "../ReviewSentence";
import { useReviewReading } from "./useReviewReading";
import { savedTargets, fetchSavedTargets } from "../../lib/watchTargets";
import ReviewTargetPicker from "../ReviewTargetPicker";
import ReviewCardDetails from "../ReviewCardDetails";
import Icon from "../Icon";
import { queue } from "../../lib/instances";
import { type WatchReviewItem } from "../../lib/watchReview";
import type { RefObject } from "react";
import type { WatchingAudioState } from "./useWatchingReviewPlayback";
import type { WatchingTranslation } from "./useWatchingReviewSession";
import type { CardDisplay } from "../../lib/reviewCard";

export const secondaryButton =
  "rounded-xl border border-border bg-surface-2 px-4 py-2.5 text-sm " +
  "font-medium text-text transition-colors hover:border-accent " +
  "disabled:opacity-50";
export const primaryButton =
  "rounded-xl bg-accent px-5 py-3 font-semibold text-accent-ink " +
  "hover:underline disabled:opacity-50";

interface WatchingReviewCardProps {
  item: WatchReviewItem;
  items: WatchReviewItem[];
  reviewCard: RefObject<HTMLElement | null>;
  busy: boolean;
  markingKnown: boolean;
  rate(rating: string): Promise<void>;
  production: boolean;
  gradeCard(grade: number): void;
  answer: {
    revealed: boolean;
    translation: WatchingTranslation;
    reveal(): Promise<void>;
  };
  audio: {
    audioState: WatchingAudioState;
    audioMessage: string;
    speaking: RefObject<boolean>;
    play(): Promise<void>;
  };
  cardDisplay: CardDisplay;
  setCardDisplay(value: CardDisplay): void;
  skip(): void;
  addSelectedTargets(added: WatchReviewItem[]): void;
}

export function WatchingReviewCard({
  item,
  items,
  reviewCard,
  busy,
  markingKnown,
  rate,
  production,
  gradeCard,
  answer,
  audio,
  cardDisplay,
  setCardDisplay,
  skip,
  addSelectedTargets,
}: WatchingReviewCardProps) {
  const { revealed, translation, reveal } = answer;
  const { selection, select } = useReviewReading(
    item.lang,
    revealed,
    item.id,
    item.focus,
    item.lineText,
  );
  const { audioState, audioMessage, speaking, play } = audio;
  const knownLabel = markingKnown ? (
    <LoadingLabel>Marking as known…</LoadingLabel>
  ) : (
    "I already know this"
  );
  return (
    <article
      key={item.id}
      ref={reviewCard}
      tabIndex={-1}
      className={
        "flex min-w-0 scroll-mt-4 flex-col gap-4 p-4 outline-none " + "sm:p-6"
      }
    >
      <div className="due-face">
        <div className="review-front flex flex-col gap-2">
          {!revealed && item.focus && item.learningKind !== "listening" && (
            <p className="due-prompt">
              {production ? "How do you say this?" : "What does this mean?"}
            </p>
          )}
          <div className="due-word flex flex-wrap items-center gap-2">
            <h2
              data-phrase={!item.focus || item.focus.length > 6 || undefined}
              className="min-w-0 break-words text-2xl font-semibold"
            >
              {item.learningKind === "listening" && !revealed
                ? "What did you hear?"
                : production && !revealed
                  ? item.meaning
                  : item.focus || "What does this line mean?"}
            </h2>
            {!revealed && (
              <button
                className="ml-auto min-h-11 text-sm text-accent"
                disabled={busy}
                aria-busy={markingKnown || undefined}
                onClick={() => void rate("already_known")}
              >
                {knownLabel}
              </button>
            )}
          </div>
          {!revealed &&
            item.learningKind !== "listening" &&
            !item.focus &&
            item.lineText !== item.focus && (
              <p
                lang={item.lang}
                className={
                  "whitespace-pre-line break-words " + "text-xl leading-relaxed"
                }
              >
                {item.lineText}
              </p>
            )}
        </div>

        {(revealed ||
          item.learningKind === "listening" ||
          (!production && frontAudioEnabled())) &&
          (hasReviewTiming(item) || speechAvailable()) && (
            <div className="due-audio grid gap-2">
              {hasReviewTiming(item) && (
                <p className="text-sm text-muted tabular-nums">
                  Episode line at{" "}
                  {formatDuration(Math.floor(item.lineStartMs / 1000) * 1000)}
                </p>
              )}
              <button
                className={`${primaryButton} w-full sm:w-fit`}
                disabled={audioState === "loading"}
                onClick={() => void play()}
                aria-keyshortcuts="s"
                title="Press S to replay this card’s audio"
              >
                {revealed && (
                  <Icon
                    name={audioState === "playing" ? "pause" : "play"}
                    size={18}
                  />
                )}
                <span className={revealed ? "sr-only" : undefined}>
                  {audioState === "loading" ? (
                    <LoadingLabel>Loading audio…</LoadingLabel>
                  ) : audioState === "playing" ? (
                    speaking.current ? (
                      "Stop voice"
                    ) : (
                      "Pause audio"
                    )
                  ) : (
                    <>
                      <Icon name="play" size={14} className="mr-1.5" />
                      {audioState === "paused"
                        ? "Resume audio"
                        : hasReviewTiming(item)
                          ? "Play episode audio"
                          : "Play with device voice"}
                    </>
                  )}
                  <kbd
                    aria-hidden="true"
                    className={
                      "review-shortcut ml-3 rounded border " +
                      "border-current/30 " +
                      "px-1.5 py-0.5 text-xs font-normal"
                    }
                  >
                    S
                  </kbd>
                </span>
              </button>
            </div>
          )}
      </div>
      {item.textTiming === "untimed" && reviewSourceLink(item) && (
        <p className="text-sm text-muted">
          This track has no timestamps for line replay.
        </p>
      )}
      {reviewSourceLink(item) && (
        <a
          className="text-accent underline py-2"
          href={reviewSourceLink(item)!.url}
          target="_blank"
          rel="noreferrer"
        >
          {reviewSourceLink(item)!.label}
        </a>
      )}
      {audioMessage && (
        <p role="status" className="text-sm text-muted">
          {audioMessage}
        </p>
      )}

      {revealed && (
        <ReviewCardDetails
          item={item}
          occurrence={selection}
          display={cardDisplay}
          onDisplayChange={(value) => {
            setCardDisplay(value);
            saveCardDisplay(value);
          }}
          episodeCard
        />
      )}
      {!revealed ? (
        <div className={"flex flex-col gap-3 border-t border-border pt-4"}>
          <button
            className={`${secondaryButton} due-reveal w-full`}
            disabled={busy}
            onClick={() => void reveal()}
          >
            Show answer
          </button>
        </div>
      ) : (
        <div className={"flex flex-col gap-4 border-t border-border pt-4"}>
          <div className="rounded-xl bg-surface-2 p-3 sm:p-4">
            <ReviewSentence
              key={item.id}
              text={item.lineText}
              lang={item.lang}
              onOccurrence={select}
            />
            {item.meaning ? (
              <p className="mt-3 leading-relaxed text-muted">{item.meaning}</p>
            ) : translation?.status === "ready" ? (
              <div className="mt-3">
                <p>{translation.text}</p>
                <small className="text-muted">Machine translation</small>
              </div>
            ) : translation?.status === "loading" ? (
              <p className="mt-3" role="status">
                <LoadingLabel>Translating…</LoadingLabel>
              </p>
            ) : translation?.status === "error" ? (
              <p className="mt-3" role="status">
                Translation unavailable.{" "}
                <button className="linklike" onClick={() => void reveal()}>
                  Retry translation
                </button>
              </p>
            ) : null}
          </div>
          {item.focus &&
            item.lineText.trim() &&
            item.lineText !== item.focus && (
              <ReviewLineMeaning
                lang={item.lang}
                line={item.lineText}
                context={item.context}
              />
            )}
        </div>
      )}

      <button
        className={
          "self-end py-2 text-sm text-muted hover:text-text " +
          "disabled:opacity-50"
        }
        disabled={busy}
        onClick={skip}
      >
        Skip for now
      </button>
      {revealed && (
        <button
          className="ml-auto min-h-11 text-sm text-accent"
          disabled={busy}
          aria-busy={markingKnown || undefined}
          onClick={() => void rate("already_known")}
        >
          {knownLabel}
        </button>
      )}
      {revealed && (
        <ReviewTargetPicker
          key={item.id}
          item={item}
          existing={savedTargets(queue.currentOwner(), item, items)}
          loadSaved={fetchSavedTargets}
          onAdded={addSelectedTargets}
        />
      )}

      {revealed && (
        <div className="episode-grades">
          {!item.dismissed && (
            <div className="coast-grades">
              {visibleGrades().map(({ rating, key, label }) => (
                <button
                  key={rating}
                  data-grade={rating}
                  aria-keyshortcuts={key}
                  aria-label={
                    rating === 3
                      ? "I remembered it"
                      : rating === 1
                        ? "Forgot. Review again soon, about 10 minutes"
                        : label
                  }
                  disabled={busy}
                  onClick={() => gradeCard(rating)}
                >
                  {label}
                  {rating === 1 && visibleGrades().length === 2 && (
                    <small>About 10 minutes</small>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
