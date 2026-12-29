import { formatDuration } from "../../lib/format";
import { daemonApi } from "../../lib/instances";
import EpisodeRecall from "../EpisodeRecall";
import type { usePlayerRecovery } from "./playerRecovery";
import EpisodeFind from "../EpisodeFind";
import EpisodeWordStudy from "../EpisodeWordStudy";
import Icon from "../Icon";
import TargetWordsPanel from "../TargetWordsPanel";
import { MomentDialog } from "./MomentDialog";
import type {
  usePlayerElement,
  usePlayerSpeedAndPreview,
  usePlaybackIntent,
  usePlaybackSession,
} from "./playerElementState";
import type { usePlayerSeeking } from "./playerSeeking";
import { PlayerSettings } from "./PlayerSettings";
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
import { TranscriptOptions } from "./TranscriptOptions";

interface StudyDialogsOptions {
  recovery: Pick<ReturnType<typeof usePlayerRecovery>, "pausePlayback">;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    | "findScope"
    | "dismissFind"
    | "attempt"
    | "availableRecall"
    | "showAttempt"
    | "finding"
    | "setFinding"
    | "setListen"
    | "sessionFlags"
    | "moment"
    | "playerSettingsOpen"
    | "setPlayerSettingsOpen"
    | "playing"
    | "saveMoment"
  >;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "sidecar" | "display" | "episodeLang" | "setTargetWords" | "sidecarKey"
  >;
  seeking: Pick<ReturnType<typeof usePlayerSeeking>, "seekToMs">;
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "sourceLang" | "appLang" | "captionControl"
  >;
  studyActions: Pick<
    ReturnType<typeof usePlayerStudyActions>,
    | "searchTranslations"
    | "selectedCue"
    | "closeMoment"
    | "replayLine"
    | "markFlag"
    | "lineToReplay"
    | "displayedIndex"
    | "closeDefinition"
  >;
  studyState: Pick<
    ReturnType<typeof usePlayerStudyState>,
    | "annotated"
    | "study"
    | "studyPreferences"
    | "studyNotice"
    | "setStudyNotice"
    | "definition"
    | "studyRepository"
    | "loadStudyTrack"
    | "setKnownLemmas"
  >;
  episode: PlayerViewProps["episode"];
  onSynthesis: PlayerViewProps["onSynthesis"];
  onTakes: PlayerViewProps["onTakes"];
  transport: Pick<
    ReturnType<typeof usePlayerTransport>,
    "playFromLine" | "playSentencePreview"
  >;
  speedState: Pick<ReturnType<typeof usePlayerSpeedAndPreview>, "speedControl">;
  preview: boolean;
  intent: Pick<ReturnType<typeof usePlaybackIntent>, "sleepTimer">;
  viewport: Pick<ReturnType<typeof usePlayerViewport>, "condensed">;
  translation: Pick<
    ReturnType<typeof usePlayerTranslations>,
    "translationTarget" | "daemonBacked"
  >;
  session: Pick<ReturnType<typeof usePlaybackSession>, "audioSrc">;
}

export function createStudyDialogs({
  recovery,
  viewState,
  transcript,
  seeking,
  element,
  studyActions,
  studyState,
  episode,
  onSynthesis,
  onTakes,
  transport,
  speedState,
  preview,
  intent,
  viewport,
  translation,
  session,
}: StudyDialogsOptions) {
  const {
    findScope,
    dismissFind,
    attempt,
    availableRecall,
    showAttempt,
    finding,
    setFinding,
    setListen,
    sessionFlags,
    moment,
    playerSettingsOpen,
    setPlayerSettingsOpen,
    playing,
    saveMoment,
  } = viewState;
  const { pausePlayback } = recovery;
  const { sidecarKey } = transcript;
  const { sidecar, display, episodeLang, setTargetWords } = transcript;
  const { seekToMs } = seeking;
  const { sourceLang, appLang, captionControl } = element;
  const {
    searchTranslations,
    selectedCue,
    closeMoment,
    replayLine,
    markFlag,
    lineToReplay,
    displayedIndex,
    closeDefinition,
  } = studyActions;
  const {
    annotated,
    study,
    studyPreferences,
    studyNotice,
    setStudyNotice,
    definition: selectedDefinition,
    studyRepository,
    loadStudyTrack,
    setKnownLemmas,
  } = studyState;
  const { playFromLine, playSentencePreview } = transport;
  const { speedControl } = speedState;
  const { sleepTimer } = intent;
  const { condensed } = viewport;
  const { translationTarget, daemonBacked } = translation;
  const { audioSrc } = session;

  const definition =
    selectedDefinition && sidecar?.lines.includes(selectedDefinition.line)
      ? selectedDefinition
      : null;
  const renderStudyDialogs = () => ({
    findDialog: finding && sidecar && (
      <EpisodeFind
        lines={sidecar.lines}
        scope={findScope}
        translations={searchTranslations}
        close={() => {
          dismissFind();
          setFinding(false);
        }}
        seek={(ms) => {
          setListen(false);
          setFinding(false);
          seekToMs(ms);
        }}
        lang={sourceLang}
        current={selectedCue?.index}
        flags={
          sessionFlags?.transcript === sidecar ? sessionFlags.ids : undefined
        }
        annotations={annotated}
      />
    ),
    recallDialog: attempt && availableRecall === attempt && sidecar && (
      <EpisodeRecall
        key={attempt.key}
        session={attempt}
        lang={episodeLang ?? sidecar.lang}
        lines={sidecar.lines}
        play={playSentencePreview}
        stop={pausePlayback}
        close={() => {
          pausePlayback();
          showAttempt(undefined);
        }}
      />
    ),
    momentDialog: moment !== undefined && sidecar && (
      <MomentDialog
        sidecar={sidecar}
        moment={moment}
        sourceLang={sourceLang}
        episode={episode}
        sidecarKey={sidecarKey}
        closeMoment={closeMoment}
        replayLine={replayLine}
        playFromLine={playFromLine}
        markFlag={markFlag}
        find={() => setFinding(true)}
      />
    ),
    settingsDialog: playerSettingsOpen && (
      <PlayerSettings
        close={() => setPlayerSettingsOpen(false)}
        speedControl={speedControl}
        timer={preview ? undefined : sleepTimer}
        condensed={condensed.enabled}
        repeat={
          !preview && lineToReplay ? () => replayLine(lineToReplay) : undefined
        }
      >
        <TranscriptOptions
          captionControl={captionControl}
          captionTrust={sidecar?.captionTrust}
          study={study}
          display={display}
          studyPreferences={studyPreferences}
          episodeLang={episodeLang}
          translationTarget={translationTarget}
        />
        <TargetWordsPanel
          initiallyCollapsed
          source={`capture:${episode.captureId ?? episode.id}`}
          title={episode.show ? `${episode.show}/${episode.title}` : episode.id}
          lang={episode.lang ?? appLang}
          playing={playing}
          onTargets={setTargetWords}
        />

        <section
          className="player-settings-section player-settings-actions"
          aria-label="Episode actions"
        >
          <button
            type="button"
            className="coast-sheet-row"
            disabled={!sidecar}
            onClick={() => {
              setPlayerSettingsOpen(false);
              setFinding(true);
            }}
          >
            <Icon name="search" size={18} /> Find in episode
          </button>
          <button
            type="button"
            className="coast-sheet-row"
            disabled={!sidecar?.lines.length}
            onClick={() => {
              setPlayerSettingsOpen(false);
              saveMoment(Math.max(0, displayedIndex));
            }}
          >
            <Icon name="flag" size={18} />
            <span>
              Save or study this line
              <small>{formatDuration(lineToReplay?.startMs ?? 0)}</small>
            </span>
          </button>
          {availableRecall && (
            <button
              className="coast-sheet-row"
              type="button"
              onClick={() => {
                setPlayerSettingsOpen(false);
                pausePlayback();
                showAttempt(availableRecall);
              }}
            >
              <Icon name="book" size={18} /> Episode recall
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setPlayerSettingsOpen(false);
              onSynthesis();
            }}
          >
            <Icon name="book" size={18} /> Study report
          </button>
          {daemonBacked && episode.takeCount > 1 && onTakes && (
            <button
              type="button"
              onClick={() => {
                setPlayerSettingsOpen(false);
                onTakes();
              }}
            >
              <Icon name="copies" size={18} /> Choose capture
            </button>
          )}
        </section>
      </PlayerSettings>
    ),
    notice: studyNotice && (
      <div role="status" className="reading-notice">
        {studyNotice}
        <button aria-label="Dismiss message" onClick={() => setStudyNotice("")}>
          ×
        </button>
      </div>
    ),
    definitionDialog: definition && sidecar && (
      <EpisodeWordStudy
        key={`${episode.id}:${definition.line.index}`}
        episode={episode}
        sidecar={sidecar}
        line={definition.line}
        initialToken={definition.token}
        tokens={definition.tokens}
        studyGroup={definition.studyGroup}
        scope={studyRepository.scope}
        loadTrack={loadStudyTrack}
        preferences={studyPreferences.preferences}
        playClip={(startMs, endMs) =>
          playSentencePreview({ ...definition.line, startMs, endMs })
        }
        onClose={closeDefinition}
        onPreferences={studyPreferences.update}
        onMarkedKnown={(lemma) =>
          setKnownLemmas((current) => new Set(current).add(lemma))
        }
        loadAudio={async () => {
          if (!audioSrc) return undefined;
          const localFetch =
            (
              globalThis as typeof globalThis & {
                CapacitorWebFetch?: typeof fetch;
              }
            ).CapacitorWebFetch ?? fetch;
          const response =
            daemonApi.hasBaseUrl && audioSrc.startsWith(daemonApi.baseUrl + "/")
              ? await daemonApi.fetchRaw(audioSrc)
              : await (audioSrc.startsWith("blob:")
                  ? localFetch.call(globalThis, audioSrc)
                  : fetch(audioSrc));
          if (!response.ok)
            throw Error("Original episode audio is unavailable.");
          return response.blob();
        }}
        onSaved={setStudyNotice}
      />
    ),
  });
  return { renderStudyDialogs };
}
