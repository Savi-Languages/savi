import ReadingDialog from "../ReadingDialog";
import { formatDuration } from "../../lib/format";
import type { Sidecar, SidecarLine } from "../../lib/types";
import Icon from "../Icon";
import LineFlagButton from "../LineFlagButton";
export function MomentDialog({
  sidecar,
  moment,
  sourceLang,
  episodeId,
  closeMoment,
  replayLine,
  playFromLine,
  markFlag,
  find,
}: {
  sidecar: Sidecar;
  moment: number;
  sourceLang: string;
  episodeId: string;
  closeMoment(): void;
  replayLine(line: SidecarLine): void;
  playFromLine(line: SidecarLine): void;
  markFlag(line: SidecarLine, sidecar: Sidecar): Promise<void>;
  find(): void;
}) {
  return (
    <ReadingDialog
      title="Save a moment"
      surface="player"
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
        {sidecar.lines
          .slice(Math.max(0, moment - 1), moment + 2)
          .map((line) => (
            <div key={line.index} aria-current={line === sidecar.lines[moment]}>
              <button type="button" onClick={() => playFromLine(line)}>
                {formatDuration(line.startMs)}
              </button>
              <span lang={sourceLang}>{line.text}</span>
              <LineFlagButton
                episodeId={episodeId}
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
