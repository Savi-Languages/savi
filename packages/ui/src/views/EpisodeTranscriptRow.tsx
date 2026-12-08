import { memo, type ComponentProps, type ReactNode } from "react";
import { formatDuration } from "../lib/format";
import {
  transcriptJoiner,
  type TranscriptGroup,
} from "../lib/transcriptGrouping";
import type { AnnotatedToken, Sidecar, SidecarLine } from "../lib/types";
import EpisodeTranscriptText from "./EpisodeTranscriptText";
import Icon from "./Icon";

type WordDisplay = Pick<
  ComponentProps<typeof EpisodeTranscriptText>,
  "wordColor" | "furigana" | "targetLemmas" | "onWord"
>;
interface RowProps extends WordDisplay {
  group: TranscriptGroup;
  sidecar: Sidecar;
  episodeLang?: string;
  activeIndex: number;
  speaking: boolean;
  flagsOpen: boolean;
  flagCount?: number;
  localWords: ReadonlyMap<number, AnnotatedToken[]>;
  annotated: ReadonlyMap<number, AnnotatedToken[]>;
  playFromLine(line: SidecarLine): void;
  toggleFlags(group: number): void;
  flagButton(line: SidecarLine, transcript: Sidecar, group?: number): ReactNode;
}

// Only the departing and arriving captions change during normal playback.
export default memo(function EpisodeTranscriptRow({
  group,
  sidecar,
  episodeLang,
  activeIndex,
  speaking,
  flagsOpen,
  flagCount,
  localWords,
  annotated,
  playFromLine,
  toggleFlags,
  flagButton,
  wordColor,
  furigana,
  targetLemmas,
  onWord,
}: RowProps) {
  return (
    <div className={activeIndex >= 0 ? "line active" : "line"}>
      <button
        className="line-time"
        onClick={() => playFromLine(group.lines[0])}
        aria-label={`Play from ${formatDuration(group.startMs)}`}
      >
        <Icon name="play" size={12} />
        <span>{formatDuration(group.startMs)}</span>
      </button>
      <span className="line-text" lang={episodeLang ?? "und"}>
        {group.lines.map((line, index) => {
          const local = localWords.get(line.index);
          const tokens = local ?? annotated.get(line.index);
          return (
            <span
              key={line.index}
              data-cue-position={group.positions[index]}
              aria-current={group.positions[index] === activeIndex || undefined}
              className={
                speaking && group.positions[index] === activeIndex
                  ? "speaking-cue"
                  : undefined
              }
            >
              {index > 0 &&
                transcriptJoiner(group.lines[index - 1].text, line.text)}
              {tokens ? (
                <EpisodeTranscriptText
                  line={line}
                  tokens={tokens}
                  wordColor={wordColor && !local}
                  furigana={furigana}
                  targetLemmas={targetLemmas}
                  onWord={onWord}
                />
              ) : (
                line.text
              )}
            </span>
          );
        })}
      </span>
      {group.lines.length === 1 ? (
        <div className="line-flag-action">
          {flagButton(group.lines[0], sidecar)}
        </div>
      ) : (
        <>
          <button
            type="button"
            className="line-flag-button"
            aria-label={"Flag a line at " + formatDuration(group.startMs)}
            data-has-flags={!!flagCount || undefined}
            aria-description={
              flagCount
                ? `${flagCount} of ` + `${group.lines.length} lines saved`
                : undefined
            }
            aria-controls={`flag-lines-${group.positions[0]}`}
            aria-expanded={flagsOpen}
            onClick={() => toggleFlags(group.positions[0])}
          >
            <Icon name="flag" size={16} />
          </button>
          <div
            className="line-flag-choices"
            id={`flag-lines-${group.positions[0]}`}
            hidden={!flagsOpen}
          >
            {flagCount !== undefined &&
              group.lines.map((line) => (
                <div key={line.index}>
                  <span>{line.text}</span>
                  {flagButton(line, sidecar, group.positions[0])}
                </div>
              ))}
          </div>
        </>
      )}
    </div>
  );
});
