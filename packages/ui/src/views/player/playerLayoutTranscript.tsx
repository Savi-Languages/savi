import { resumePositionMs } from "../../lib/playbackPosition";
import { transcriptGroupText } from "../../lib/transcriptGrouping";
import EpisodeTranscriptRow from "../EpisodeTranscriptRow";
import LegacyPositionRecovery from "../LegacyPositionRecovery";
import { ReaderHeading, ReaderPaper } from "../ReadListenPage";
import type { useCheckpointState } from "./playerCheckpoints";
import type { usePlayerElement } from "./playerElementState";
import type { usePlayerTimeState } from "./playerPosition";
import type { usePlayerSeeking } from "./playerSeeking";
import type {
  usePlayerTranscript,
  usePlayerViewport,
} from "./playerTranscript";
import type {
  usePlayerStudyActions,
  usePlayerStudyState,
  usePlayerTranslations,
} from "./playerTranscriptStudy";
import type { usePlayerTransport } from "./playerTransport";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";

interface PlayerTranscriptPaperOptions {
  studyActions: Pick<
    ReturnType<typeof usePlayerStudyActions>,
    | "titleForView"
    | "showLabelForView"
    | "transcriptGroups"
    | "displayedIndex"
    | "selectedCue"
    | "displayAnnotations"
    | "openDefinition"
    | "toggleFlags"
    | "markFlag"
  >;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "sidecar" | "wordColor" | "furigana" | "targetLemmas" | "showTranslations"
  >;
  viewport: Pick<
    ReturnType<typeof usePlayerViewport>,
    "transcriptRef" | "markUserScroll" | "registerGroup"
  >;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "listen" | "flagGroup">;
  preview: boolean;
  episode: PlayerViewProps["episode"];
  checkpoints: Pick<ReturnType<typeof useCheckpointState>, "posKey">;
  seeking: Pick<ReturnType<typeof usePlayerSeeking>, "seekToMs">;
  time: Pick<ReturnType<typeof usePlayerTimeState>, "durationMs" | "currentMs">;
  element: Pick<ReturnType<typeof usePlayerElement>, "sourceLang">;
  transport: Pick<
    ReturnType<typeof usePlayerTransport>,
    "showPause" | "playFromLine"
  >;
  studyState: Pick<ReturnType<typeof usePlayerStudyState>, "localWords">;
  translation: Pick<
    ReturnType<typeof usePlayerTranslations>,
    "translationTarget" | "translations" | "ensureTranslation"
  >;
}

export function createPlayerTranscriptPaper({
  studyActions,
  transcript,
  viewport,
  viewState,
  preview,
  episode,
  checkpoints,
  seeking,
  time,
  element,
  transport,
  studyState,
  translation,
}: PlayerTranscriptPaperOptions) {
  const {
    titleForView,
    showLabelForView,
    transcriptGroups,
    displayedIndex,
    selectedCue,
    displayAnnotations,
    openDefinition,
    toggleFlags,
    markFlag,
  } = studyActions;
  const { sidecar, wordColor, furigana, targetLemmas, showTranslations } =
    transcript;
  const { transcriptRef, markUserScroll, registerGroup } = viewport;
  const { listen, flagGroup } = viewState;
  const { posKey } = checkpoints;
  const { seekToMs } = seeking;
  const { durationMs, currentMs } = time;
  const { sourceLang } = element;
  const { showPause, playFromLine } = transport;
  const { localWords } = studyState;
  const { translationTarget, translations, ensureTranslation } = translation;

  const renderTranscriptPaper = () => {
    const title = {
      title: titleForView ?? "",
      subtitle: showLabelForView,
    };
    return (
      sidecar !== null && (
        <ReaderPaper
          scrollRef={transcriptRef}
          listen={listen}
          timed
          label="Episode transcript"
          className={
            transcriptGroups.length > 100
              ? "transcript transcript-long"
              : "transcript"
          }
          onTouchMove={markUserScroll}
          onWheel={markUserScroll}
        >
          <ReaderHeading {...title} />
          {!preview && (
            <LegacyPositionRecovery
              key={episode.id}
              episodeKey={posKey}
              legacyId={episode.id}
              episode={episode}
              lines={sidecar.lines}
              title={titleForView}
              onRecover={(ms) => seekToMs(resumePositionMs(ms, durationMs))}
            />
          )}
          {transcriptGroups.map((group) => {
            const active = group.positions.includes(displayedIndex);
            return (
              <EpisodeTranscriptRow
                key={group.positions[0]}
                group={group}
                sidecar={sidecar}
                episodeId={episode.id}
                episodeLang={sourceLang}
                register={registerGroup}
                activeIndex={active ? displayedIndex : -1}
                speaking={
                  !!(
                    active &&
                    showPause &&
                    selectedCue &&
                    currentMs >= selectedCue.startMs &&
                    currentMs < selectedCue.endMs
                  )
                }
                localWords={localWords}
                annotated={displayAnnotations}
                wordColor={wordColor}
                furigana={furigana}
                targetLemmas={targetLemmas}
                onWord={openDefinition}
                playFromLine={playFromLine}
                flagsOpen={flagGroup === group.positions[0]}
                toggleFlags={toggleFlags}
                markFlag={markFlag}
                translation={
                  showTranslations && translationTarget
                    ? translations.get(transcriptGroupText(group.lines))
                    : undefined
                }
                retryTranslation={ensureTranslation}
              />
            );
          })}
        </ReaderPaper>
      )
    );
  };
  return { renderTranscriptPaper };
}
