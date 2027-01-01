import type { useCheckpointState } from "./playerCheckpoints";
import { ListeningCaptions } from "../ListeningCaptions";
import { formatDuration } from "../../lib/format";
import { nextLineStart, prevLineStart } from "../../lib/sidecarSync";
import FaultNotice from "../FaultNotice";
import LoadingLabel from "../LoadingLabel";
import { CompactPlayer } from "../MiniPlayer";
import {
  Listening,
  PassageSteps,
  ReadListenPage,
  ReaderTransport,
} from "../ReadListenPage";
import { TimerButton } from "../SleepTimerControl";
import { EpisodeNavigation } from "./EpisodeNavigation";
import type { useStreamState, usePlayerAudioSource } from "./playerAudioSource";
import type {
  usePlaybackIntent,
  usePlaybackSession,
  usePlayerElement,
  usePlayerSpeedAndPreview,
} from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type { createStudyDialogs } from "./playerLayoutDialogs";
import type { createPlayerTranscriptPaper } from "./playerLayoutTranscript";
import type { renderPlayerElement } from "./playerMediaElement";
import type {
  usePlayerTimeState,
  useSeekState,
  usePlayerPosition,
} from "./playerPosition";
import type { usePlayerRecovery } from "./playerRecovery";
import type { usePlayerSeeking } from "./playerSeeking";
import type {
  usePlayerTranscript,
  useEpisodeArtwork,
} from "./playerTranscript";
import type { usePlayerStudyActions } from "./playerTranscriptStudy";
import type { usePlayerTransport } from "./playerTransport";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { createPortal } from "react-dom";

interface PlayerLayoutOptions {
  checkpoints: Pick<ReturnType<typeof useCheckpointState>, "seekCountRef">;
  minimized: boolean;
  withSidebar: boolean;
  competingAudio: boolean;
  preview: boolean;
  footerInset: boolean;
  transport: Pick<
    ReturnType<typeof usePlayerTransport>,
    "showPause" | "togglePlay"
  >;
  studyActions: Pick<
    ReturnType<typeof usePlayerStudyActions>,
    | "titleForView"
    | "showLabelForView"
    | "lineToReplay"
    | "replayLine"
    | "captionTranslation"
    | "displayAnnotations"
  >;
  time: Pick<ReturnType<typeof usePlayerTimeState>, "currentMs" | "durationMs">;
  onExpand: PlayerViewProps["onExpand"];
  onDismiss: PlayerViewProps["onDismiss"];
  dockHost: PlayerViewProps["dockHost"];
  onBack: PlayerViewProps["onBack"];
  episodeNavigation: PlayerViewProps["episodeNavigation"];
  episode: PlayerViewProps["episode"];
  activity: Pick<ReturnType<typeof usePlayerEngagement>, "engagement">;
  seekState: Pick<ReturnType<typeof useSeekState>, "persistBeforeClose">;
  recovery: Pick<
    ReturnType<typeof usePlayerRecovery>,
    "pausePlayback" | "recoverAudio"
  >;
  playbackElement: ReturnType<typeof renderPlayerElement>;
  dialogs: Pick<ReturnType<typeof createStudyDialogs>, "renderStudyDialogs">;
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "playButton" | "sleepTimer"
  >;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "previewBusy" | "audioSrc" | "playbackNotice"
  >;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "transportLines" | "sidecar" | "sidecarKey"
  >;
  seeking: Pick<
    ReturnType<typeof usePlayerSeeking>,
    "goPrev" | "goNext" | "seekBarPositionMs" | "range"
  >;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    | "listen"
    | "setListen"
    | "playerSettingsOpen"
    | "setPlayerSettingsOpen"
    | "audioError"
    | "setAudioError"
    | "error"
    | "setReloadNonce"
  >;
  stream: Pick<ReturnType<typeof useStreamState>, "streamRef">;
  source: Pick<ReturnType<typeof usePlayerAudioSource>, "setAudioUrlNonce">;
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "audioBlocked" | "sourceLang" | "captionControl"
  >;
  artwork: Pick<ReturnType<typeof useEpisodeArtwork>, "artworkUrl">;
  transcriptPaper: Pick<
    ReturnType<typeof createPlayerTranscriptPaper>,
    "renderTranscriptPaper"
  >;
  position: Pick<ReturnType<typeof usePlayerPosition>, "displayedDurationMs">;
  speedState: Pick<
    ReturnType<typeof usePlayerSpeedAndPreview>,
    "cycleSpeed" | "speed"
  >;
}

export function renderPlayerLayout({
  checkpoints,
  minimized,
  withSidebar,
  competingAudio,
  preview,
  footerInset,
  transport,
  studyActions,
  time,
  onExpand,
  onDismiss,
  dockHost,
  onBack,
  episodeNavigation,
  episode,
  activity,
  seekState,
  recovery,
  playbackElement,
  dialogs,
  intent,
  session,
  transcript,
  seeking,
  viewState,
  stream,
  source,
  element,
  artwork,
  transcriptPaper,
  position,
  speedState,
}: PlayerLayoutOptions) {
  const { showPause, togglePlay } = transport;
  const {
    titleForView,
    showLabelForView,
    lineToReplay,
    replayLine,
    captionTranslation,
    displayAnnotations,
  } = studyActions;
  const { seekCountRef } = checkpoints;
  const { currentMs, durationMs } = time;
  const { engagement } = activity;
  const { persistBeforeClose } = seekState;
  const { pausePlayback, recoverAudio } = recovery;
  const { renderStudyDialogs } = dialogs;
  const { playButton, sleepTimer } = intent;
  const { previewBusy, audioSrc, playbackNotice } = session;
  const { transportLines, sidecar, sidecarKey } = transcript;
  const { goPrev, goNext, seekBarPositionMs, range } = seeking;
  const {
    listen,
    setListen,
    playerSettingsOpen,
    setPlayerSettingsOpen,
    audioError,
    setAudioError,
    error,
    setReloadNonce,
  } = viewState;
  const { streamRef } = stream;
  const { setAudioUrlNonce } = source;
  const { audioBlocked, sourceLang, captionControl } = element;
  const { artworkUrl } = artwork;
  const { renderTranscriptPaper } = transcriptPaper;
  const { displayedDurationMs } = position;
  const { cycleSpeed, speed } = speedState;

  if (minimized) {
    // Only the compact controls move to the shell. The audio element
    // retains its identity across navigation, expand and minimize.
    const controls = (
      <div
        className={
          withSidebar
            ? "relative z-20 w-full"
            : "fixed inset-x-2 z-[25] " +
              "bottom-[calc(8px+env(safe-area-inset-bottom))] " +
              "md:bottom-3 md:left-2 md:right-3"
        }
      >
        <CompactPlayer
          playing={showPause}
          toggle={togglePlay}
          blocked={competingAudio ? "Playback paused during Review" : undefined}
          title={titleForView ?? ""}
          subtitle={
            formatDuration(currentMs) + " / " + formatDuration(durationMs)
          }
          expand={onExpand}
          expandLabel="Open the player"
          closeLabel="Close the player"
          dismiss={() => {
            engagement.sample();
            persistBeforeClose.current();
            pausePlayback();
            onDismiss?.();
          }}
        />
      </div>
    );
    return (
      <>
        {playbackElement}
        {withSidebar && dockHost ? createPortal(controls, dockHost) : controls}
      </>
    );
  }

  const {
    findDialog,
    recallDialog,
    momentDialog,
    settingsDialog,
    notice,
    definitionDialog,
  } = renderStudyDialogs();
  const action = {
    playing: showPause,
    onToggle: togglePlay,
    buttonRef: playButton,
    label: previewBusy ? "Cancel playback request" : undefined,
  };
  const title = {
    title: titleForView ?? "",
    subtitle: showLabelForView,
  };
  const lineTools = (
    <>
      <PassageSteps
        unit="line"
        previous={
          prevLineStart(transportLines, currentMs) === null ? undefined : goPrev
        }
        next={
          nextLineStart(transportLines, currentMs) === null ? undefined : goNext
        }
      />
      {!preview && <TimerButton timer={sleepTimer} playButton={playButton} />}
    </>
  );

  return (
    <>
      {playbackElement}
      <ReadListenPage
        className={
          footerInset
            ? "screen playback-screen with-mini-player"
            : "screen playback-screen"
        }
        listen={listen}
        setListen={setListen}
        backLabel="Back"
        onBack={onBack}
        settingsLabel="Player settings"
        settingsOpen={playerSettingsOpen}
        onSettings={() => setPlayerSettingsOpen(true)}
      >
        {(episodeNavigation || !listen || !sidecar) && (
          <div className="reader-queue-tools">
            {episodeNavigation && <EpisodeNavigation {...episodeNavigation} />}
            {(!listen || !sidecar) && lineTools}
          </div>
        )}
        {audioError !== null && (
          <div className="player-audio-fault">
            <FaultNotice fault={audioError} />
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                if (audioSrc === null && !streamRef.current) {
                  setAudioError(null);
                  setAudioUrlNonce((n) => n + 1);
                } else void recoverAudio(false);
              }}
            >
              Retry audio
            </button>
          </div>
        )}

        {error !== null && (
          <div className="center-state">
            <div>
              <p>Couldn't load the episode.</p>
              <FaultNotice fault={error} />
              <button
                type="button"
                className="primary-btn"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {error === null && sidecar === null && (
          <div className="center-state">
            <LoadingLabel>Loading transcript…</LoadingLabel>
          </div>
        )}

        {listen && sidecar && (
          <Listening
            {...title}
            action={{ ...action, disabled: audioBlocked }}
            cover={{ url: artworkUrl, title: episode.title ?? "" }}
          >
            {lineToReplay && (
              <ListeningCaptions
                key={JSON.stringify([
                  sidecarKey,
                  lineToReplay.index,
                  seekCountRef.current,
                ])}
                now={currentMs}
                control={captionControl}
                line={lineToReplay}
                tokens={displayAnnotations.get(lineToReplay.index)}
                translation={captionTranslation}
                lang={sourceLang}
                read={() => setListen(false)}
                replay={
                  preview || audioBlocked || previewBusy
                    ? undefined
                    : () => replayLine(lineToReplay)
                }
              />
            )}
          </Listening>
        )}
        {renderTranscriptPaper()}

        {findDialog}
        {recallDialog}
        {momentDialog}
        {settingsDialog}
        {notice}
        {definitionDialog}
        <footer className="reading-audio-bar controls">
          {playbackNotice && (
            <p className="playback-notice" role="status">
              {playbackNotice}
            </p>
          )}
          <ReaderTransport
            action={listen && sidecar ? undefined : action}
            position={seekBarPositionMs}
            duration={displayedDurationMs}
            currentLabel={formatDuration(seekBarPositionMs)}
            durationLabel={formatDuration(displayedDurationMs)}
            range={range}
          >
            <button
              className="reader-playback-menu"
              onClick={cycleSpeed}
              aria-label={"Playback speed " + speed + "×"}
            >
              <strong>{speed}×</strong>
            </button>
            {listen && sidecar && lineTools}
          </ReaderTransport>
        </footer>
      </ReadListenPage>
    </>
  );
}
