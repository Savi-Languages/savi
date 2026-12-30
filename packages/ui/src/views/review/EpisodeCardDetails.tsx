import type { ReactNode } from "react";
import type { CardDisplay } from "../../lib/reviewCard";
import type { WatchReviewItem } from "../../lib/watchReview";
import { speak } from "../../lib/speech";
import Icon from "../Icon";
import ReviewDetailsSheet from "../ReviewDetailsSheet";
import SubtitleContext from "../SubtitleContext";

export function EpisodeCardDetails({
  item,
  reading,
  display,
  onDisplayChange,
  open,
  onOpen,
  onClose,
  pitch,
  children,
}: {
  item: WatchReviewItem;
  reading?: string;
  display: CardDisplay;
  onDisplayChange?: (value: CardDisplay) => void;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  pitch: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <button
        className="episode-detail-trigger"
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        Card details
      </button>
      <ReviewDetailsSheet
        key={JSON.stringify([
          item.episodeId,
          item.id,
          item.lang,
          item.focus,
          item.lineText,
        ])}
        open={open}
        episode
        display={display}
        onDisplayChange={onDisplayChange}
        close={onClose}
        lang={item.lang}
        word={item.focus}
        reading={reading}
        source={item.episodeTitle || item.show}
        sentence={item.lineText}
        meaning={item.meaning ?? ""}
      >
        <div className="review-followup episode-detail-content">
          <div className="recall-word">
            <strong lang={item.lang}>{item.focus}</strong>
            {display.reading && reading && (
              <span lang={item.lang}>{reading}</span>
            )}
            <button
              aria-label="Play word"
              onClick={() => speak(reading || item.focus, item.lang)}
            >
              <Icon name="volume" size={18} />
            </button>
          </div>
          {item.meaning && <p>{item.meaning}</p>}
          {pitch}
          <h3>{item.episodeTitle}</h3>
          <SubtitleContext
            line={item.lineText}
            lang={item.lang}
            focus={item.focus}
          />
          {children}
        </div>
      </ReviewDetailsSheet>
    </>
  );
}
