import type { ShelfEpisode } from "../../lib/reviewEpisodeShelf";
import type { LibraryEpisode } from "../../lib/driveLibrary";
import ReadingDialog from "../ReadingDialog";
import EpisodeSuggestions from "../EpisodeSuggestions";
import { rowTitle } from "../ReviewShelfRows";
import { episodeCaption } from "./episodeCaption";

export function EpisodeReviewSheet({
  row,
  episode,
  ready,
  size,
  onAdded,
  close,
  review,
}: {
  row: ShelfEpisode;
  episode: LibraryEpisode;
  ready: number;
  size: number;
  onAdded?(): void;
  close(): void;
  review(): void;
}) {
  return (
    <ReadingDialog
      sheet
      title={episodeCaption(row.show, rowTitle(row), false)}
      onClose={close}
    >
      <div className="coast-tools coast-card-source">
        <p>{row.show}</p>
        {ready > 0 ? (
          <button
            className="coast-sheet-done"
            onClick={() => {
              close();
              review();
            }}
          >
            Review cards · {ready}
          </button>
        ) : (
          <p>No cards due.</p>
        )}
        <EpisodeSuggestions
          key={episode.id}
          episode={episode}
          initialCount={size}
          onSaved={() => onAdded?.()}
        />
      </div>
    </ReadingDialog>
  );
}
