import MomentBookmark from "../MomentBookmark";
import type { LibraryEpisode } from "../../lib/driveLibrary";
import { listeningReviewItem } from "../../lib/readingStudy";
import ReadingDialog from "../ReadingDialog";
import { formatDuration } from "../../lib/format";
import type { Sidecar, SidecarLine } from "../../lib/types";
import Icon from "../Icon";
import LineFlagButton from "../LineFlagButton";
export function MomentDialog({
  sidecar,
  moment,
  sourceLang,
  episode,
  sidecarKey,
  closeMoment,
  replayLine,
  playFromLine,
  markFlag,
  find,
}: {
  sidecar: Sidecar;
  moment: number;
  sourceLang: string;
  episode: LibraryEpisode;
  sidecarKey: string;
  closeMoment(): void;
  replayLine(line: SidecarLine): void;
  playFromLine(line: SidecarLine): void;
  markFlag(line: SidecarLine, sidecar: Sidecar): Promise<void>;
  find(): void;
}) {
  return (
    <ReadingDialog
      title="Save a moment"
      sheet
      onClose={closeMoment}
      footer={
        <button
          type="button"
          className="coast-sheet-done"
          onClick={closeMoment}
        >
          <Icon name="play" size={15} /> Return to audio
        </button>
      }
    >
      <div className="moment-lines">
        {sidecar.lines[moment] && (
          <section className="coast-moment-preview">
            <span lang={sourceLang}>{sidecar.lines[moment].text}</span>
            <button
              type="button"
              aria-label="Replay this sentence"
              onClick={() => replayLine(sidecar.lines[moment])}
            >
              <Icon name="volume" size={19} />
            </button>
          </section>
        )}
        {sidecar.lines[moment] && (
          <MomentBookmark
            key={sidecarKey + ":" + moment}
            item={listeningReviewItem(
              episode,
              sourceLang,
              sidecar.lines[moment],
              sidecar.lines,
              moment,
            )}
          />
        )}
        {sidecar.lines
          .slice(Math.max(0, moment - 1), moment + 2)
          .map((line) => (
            <div key={line.index}>
              <button type="button" onClick={() => playFromLine(line)}>
                {formatDuration(line.startMs)}
              </button>
              <span lang={sourceLang}>{line.text}</span>
              <LineFlagButton
                episodeId={episode.id}
                lineId={line.index}
                onFlag={() => markFlag(line, sidecar)}
              />
            </div>
          ))}
        <button
          type="button"
          className="coast-sheet-row"
          onClick={() => {
            closeMoment();
            find();
          }}
        >
          <Icon name="search" /> Find another line
        </button>
      </div>
    </ReadingDialog>
  );
}
