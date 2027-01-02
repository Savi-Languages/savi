import { useState, type ReactNode } from "react";
import type { CardDisplay } from "../../lib/reviewCard";
import type { WatchReviewItem } from "../../lib/watchReview";
import type { EpisodeAudio } from "./useWatchingReviewPlayback";
import ReviewDetailsSheet from "../ReviewDetailsSheet";
import Icon from "../Icon";
import SubtitleContext from "../SubtitleContext";
import LoadingLabel from "../LoadingLabel";

export function EpisodeCardDetails({
  item,
  display,
  onDisplayChange,
  audio,
  reading,
  translation,
  children,
}: {
  item: WatchReviewItem;
  display: CardDisplay;
  onDisplayChange?: (value: CardDisplay) => void;
  audio?: EpisodeAudio;
  reading?: string;
  translation?: ReactNode;
  children: ReactNode;
}) {
  const [open, show] = useState(false);
  const loading = audio?.audioState === "loading";
  const playing = audio?.audioState === "playing";
  const paused = audio?.audioState === "paused";
  return (
    <>
      <button
        type="button"
        className="episode-detail-trigger"
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        <Icon name="book" size={18} /> Card details
      </button>
      <ReviewDetailsSheet
        open={open}
        episode
        display={display}
        onDisplayChange={onDisplayChange}
        close={() => show(false)}
        lang={item.lang}
        word={item.focus}
        reading={reading}
        source={item.episodeTitle || item.show}
        sentence={item.lineText}
        meaning={item.meaning ?? ""}
        pronunciation={
          audio && (
            <button
              type="button"
              aria-label="Play word"
              onClick={() => audio.playWord(reading || item.focus)}
            >
              <Icon name="volume" size={19} />
            </button>
          )
        }
      >
        <div className="review-followup episode-detail-content">
          <h3 className="study-source">
            {item.episodeTitle?.startsWith(item.show)
              ? item.episodeTitle
              : [item.show, item.episodeTitle].filter(Boolean).join(" · ")}
          </h3>
          {item.lineText && (
            <SubtitleContext
              line={item.lineText}
              lang={item.lang}
              focus={item.focus}
              translation={translation}
              audio={
                audio?.available === true && (
                  <button
                    type="button"
                    disabled={loading}
                    aria-label={
                      loading
                        ? "Loading sentence"
                        : playing
                          ? audio.speaking.current
                            ? "Stop sentence"
                            : "Pause sentence"
                          : paused
                            ? "Resume sentence"
                            : "Play sentence"
                    }
                    onClick={() => void audio.play()}
                  >
                    {loading ? (
                      <LoadingLabel>{null}</LoadingLabel>
                    ) : (
                      <Icon name={playing ? "pause" : "volume"} size={18} />
                    )}
                  </button>
                )
              }
            />
          )}
          {audio?.audioMessage && <p role="status">{audio.audioMessage}</p>}
          {children}
        </div>
      </ReviewDetailsSheet>
    </>
  );
}
