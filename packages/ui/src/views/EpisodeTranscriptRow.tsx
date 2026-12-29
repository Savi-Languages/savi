import { memo, useCallback, useId, type ComponentProps } from "react";
import { Passage } from "../coast/ReadListenPage";
import { PassageTranslation, type TranslationState } from "./PassageText";
import LineFlagButton from "./LineFlagButton";
import { formatDuration } from "../lib/format";
import {
  transcriptJoiner,
  transcriptGroupText,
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
  episodeId: string;
  register(group: TranscriptGroup, el: HTMLElement | null): void;
  translation?: TranslationState;
  retryTranslation(text: string, retry: boolean): void;
  localWords: ReadonlyMap<number, AnnotatedToken[]>;
  annotated: ReadonlyMap<number, AnnotatedToken[]>;
  playFromLine(line: SidecarLine): void;
  toggleFlags(group: number): void;
  markFlag(line: SidecarLine, transcript: Sidecar): Promise<void>;
}

// Only the departing and arriving captions change during normal playback.
export default memo(function EpisodeTranscriptRow({
  group,
  sidecar,
  episodeLang,
  activeIndex,
  speaking,
  flagsOpen,
  episodeId,
  register,
  translation,
  retryTranslation,
  localWords,
  annotated,
  playFromLine,
  toggleFlags,
  markFlag,
  wordColor,
  furigana,
  targetLemmas,
  onWord,
}: RowProps) {
  const id = useId();
  const rowRef = useCallback(
    (el: HTMLElement | null) => register(group, el),
    [group, register],
  );
  const flag = (line: SidecarLine) => (
    <LineFlagButton
      key={`${episodeId}:${line.index}`}
      episodeId={episodeId}
      lineId={line.index}
      onFlag={() => markFlag(line, sidecar)}
    />
  );
  return (
    <Passage
      rowRef={rowRef}
      className="line"
      active={activeIndex >= 0}
      playing={speaking}
      data-group-position={group.positions[0]}
      playLabel={`Play from ${formatDuration(group.startMs)}`}
      onPlayCue={() => playFromLine(group.lines[0])}
    >
      <p className="line-text" lang={episodeLang ?? "und"}>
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
      </p>
      {group.lines.length === 1 ? (
        flag(group.lines[0])
      ) : (
        <>
          <button
            type="button"
            className="line-flag-button"
            aria-label={"Flag a line at " + formatDuration(group.startMs)}
            aria-controls={flagsOpen ? id : undefined}
            aria-expanded={flagsOpen}
            onClick={() => toggleFlags(group.positions[0])}
          >
            <Icon name="flag" size={16} />
          </button>
          {flagsOpen && (
            <span className="line-flag-choices" id={id}>
              {group.lines.map((line) => (
                <span key={line.index}>
                  <span>{line.text}</span>
                  {flag(line)}
                </span>
              ))}
            </span>
          )}
        </>
      )}
      {translation && (
        <PassageTranslation
          state={translation}
          retry={() => retryTranslation(transcriptGroupText(group.lines), true)}
        />
      )}
    </Passage>
  );
});
