import { useState, type ReactNode } from "react";
import type { CardDisplay } from "../../lib/reviewCard";
import { speak } from "../../lib/speech";
import type { WatchReviewItem } from "../../lib/watchReview";
import Icon from "../Icon";
import ReviewDetailsSheet from "../ReviewDetailsSheet";
import SubtitleContext from "../SubtitleContext";

// The saved line belongs to the card. Optional dictionary details can
// arrive or fail independently without resetting its question thread.
export default function EpisodeCardDetails({
  item,
  display,
  onDisplayChange,
  studyContext,
  reading,
  offset,
  inline,
  pitch,
  children,
}: {
  item: WatchReviewItem;
  display: CardDisplay;
  onDisplayChange?: (value: CardDisplay) => void;
  studyContext: string;
  reading?: string;
  offset?: number;
  inline: ReactNode;
  pitch?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div data-episode-details className="space-y-4 border-t border-border pt-4">
      {inline}
      <button
        className="episode-detail-trigger"
        aria-haspopup="dialog"
        onClick={(event) => {
          // A WebKit tap can open the sheet without focusing its trigger.
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
      >
        Card details
      </button>
      <ReviewDetailsSheet
        open={open}
        episode
        display={display}
        onDisplayChange={onDisplayChange}
        close={() => setOpen(false)}
        lang={item.lang}
        word={item.focus}
        reading={reading}
        offset={offset}
        source={item.episodeTitle || item.show || ""}
        sentence={item.lineText}
        context={Array.from(studyContext || item.context?.join("\n") || "")
          .slice(0, 6000)
          .join("")}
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
          {item.episodeTitle && <h3>{item.episodeTitle}</h3>}
          {item.lineText?.trim() && (
            <SubtitleContext
              line={item.lineText}
              lang={item.lang}
              focus={item.focus}
              offset={offset}
            />
          )}
          {children}
        </div>
      </ReviewDetailsSheet>
    </div>
  );
}
