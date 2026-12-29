import { trackAnalyticsEvent } from "../../lib/analytics";
import { shouldAutoRecover } from "../../lib/audioRecovery";
import { positions } from "../../lib/instances";
import { hasNativePlayback, PlaybackElement } from "../../lib/playbackElement";
import { nativeCheckpointMayStart } from "../../lib/playbackPosition";
import { fault } from "../../lib/saviError";
import type { useCheckpointState } from "./playerCheckpoints";
import type { usePlayerClock } from "./playerClock";
import type {
  usePlaybackSession,
  usePlayerElement,
  usePlaybackIntent,
} from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type { createMetadataHandlers } from "./playerMediaMetadata";
import type { usePlaybackStarted } from "./playerMediaSession";
import type {
  usePlayerPosition,
  useSeekState,
  usePlayerTimeState,
} from "./playerPosition";
import type { usePlayerQueue } from "./playerQueue";
import type { usePlayerRecovery } from "./playerRecovery";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";

interface PlayerElementOptions {
  preview: boolean;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    | "native"
    | "audioSrc"
    | "autoRecoverAtRef"
    | "wantPlayRef"
    | "subtitleBoundaryRef"
    | "sentencePreviewRef"
  >;
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef" | "competing">;
  accountId: PlayerViewProps["accountId"];
  episode: PlayerViewProps["episode"];
  handoff: PlayerViewProps["handoff"];
  onEnded: PlayerViewProps["onEnded"];
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "playAfterFallbackRef" | "stopPendingPlayback"
  >;
  clock: Pick<
    ReturnType<typeof usePlayerClock>,
    "stopClock" | "startClock" | "handleTimeUpdate" | "sample"
  >;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "lastGoodRef"
    | "dirtyRef"
    | "checkpointReadyRef"
    | "restoredRef"
    | "restoredTargetRef"
    | "movedAtRef"
    | "posKey"
  >;
  position: Pick<
    ReturnType<typeof usePlayerPosition>,
    | "checkpointAllowed"
    | "savePosition"
    | "reanchoredSeek"
    | "positionIsListeners"
    | "updatePositionState"
    | "lengthMs"
  >;
  recovery: Pick<ReturnType<typeof usePlayerRecovery>, "recoverAudio">;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "setAudioError" | "setPlaying"
  >;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "nativeAdvancedAwayRef" | "recoveringRef" | "pendingSeekRef"
  >;
  activity: Pick<
    ReturnType<typeof usePlayerEngagement>,
    "holdAudible" | "releaseAudible" | "trackerRef"
  >;
  started: Pick<ReturnType<typeof usePlaybackStarted>, "playbackStarted">;
  time: Pick<ReturnType<typeof usePlayerTimeState>, "setCurrentMs">;
  navigation: Pick<ReturnType<typeof usePlayerQueue>, "continueQueue">;
  metadata: Pick<ReturnType<typeof createMetadataHandlers>, "metadataHandlers">;
}

export function renderPlayerElement({
  preview,
  session,
  element,
  accountId,
  episode,
  handoff,
  onEnded,
  intent,
  clock,
  checkpoints,
  position,
  recovery,
  viewState,
  seekState,
  activity,
  started,
  time,
  navigation,
  metadata,
}: PlayerElementOptions) {
  const {
    native,
    audioSrc,
    autoRecoverAtRef,
    wantPlayRef,
    subtitleBoundaryRef,
    sentencePreviewRef,
  } = session;
  const { audioRef, competing } = element;
  const { playAfterFallbackRef, stopPendingPlayback } = intent;
  const { stopClock, startClock, handleTimeUpdate, sample } = clock;
  const {
    lastGoodRef,
    dirtyRef,
    checkpointReadyRef,
    restoredRef,
    restoredTargetRef,
    movedAtRef,
    posKey,
  } = checkpoints;
  const {
    checkpointAllowed,
    savePosition,
    reanchoredSeek,
    positionIsListeners,
    updatePositionState,
    lengthMs,
  } = position;
  const { recoverAudio } = recovery;
  const { setAudioError, setPlaying } = viewState;
  const { nativeAdvancedAwayRef, recoveringRef, pendingSeekRef } = seekState;
  const { holdAudible, releaseAudible, trackerRef } = activity;
  const { playbackStarted } = started;
  const { setCurrentMs } = time;
  const { continueQueue } = navigation;
  const { metadataHandlers } = metadata;

  // One playback element for both the full transcript and compact player.
  // Keeping it at the same child position prevents React (and Android's
  // foreground service bridge) from restarting audio when navigation changes.
  const playbackElement = (!preview || !native) && (
    <PlaybackElement
      ref={audioRef}
      src={audioSrc ?? undefined}
      keepAlive={hasNativePlayback()}
      resumeOwner={accountId}
      resumeEpisodeId={episode.id}
      preload="metadata"
      onError={() => {
        if (preview) return;
        playAfterFallbackRef.current = null;
        // An errored element fires no pause, so the rAF loop would keep
        // sampling a dead element — stop it here.
        stopClock();
        // Flush where the listener got to NOW, stamped with when it was
        // observed, and clear dirty — otherwise a hide or close minutes
        // later would save it with a fresh clock over whatever another
        // device has done since.
        const good = lastGoodRef.current;
        if (dirtyRef.current && good && checkpointAllowed()) {
          if (
            savePosition(good.posMs, good.durMs, {
              flush: true,
              observedAtMs: good.atMs,
            })
          ) {
            dirtyRef.current = false;
          }
        }
        // MediaError codes: 1 aborted, 2 network (auth/unreachable),
        // 3 decode, 4 src-not-supported (load refused). Name the code so a
        // playback bug report is diagnosable.
        const me = audioRef.current?.error;
        // Chrome reports a non-2xx media response — e.g. the 401 a restarted
        // service worker gave before it could pull a token — as code 4
        // "Format error". Reload once, quietly, before believing it.
        const now = Date.now();
        if (shouldAutoRecover(autoRecoverAtRef.current, now, me?.code)) {
          autoRecoverAtRef.current = now;
          void recoverAudio(wantPlayRef.current);
          return;
        }
        const names = [
          "",
          "aborted",
          "network error",
          "decode error",
          "source not supported",
        ];
        const name = me ? (names[me.code] ?? `code ${me.code}`) : "unknown";
        setAudioError(
          fault({
            component: "ui.playerView",
            code: "audio_unloadable",
            detail: `Audio failed to load: ${name}${
              me?.message ? ` (${me.message})` : ""
            }`,
          }),
        );
      }}
      onTimeUpdate={(event) => {
        if (preview) return;
        const audio = event.currentTarget;
        if (
          hasNativePlayback() &&
          !checkpointReadyRef.current &&
          nativeCheckpointMayStart(
            restoredRef.current,
            nativeAdvancedAwayRef.current,
            restoredTargetRef.current,
            audio.readyState,
          )
        ) {
          checkpointReadyRef.current = true;
        }
        const restoredTarget = restoredTargetRef.current;
        if (
          restoredTarget !== null &&
          Math.abs(audio.currentTime * 1000 - restoredTarget) < 1000
        ) {
          restoredTargetRef.current = null;
          checkpointReadyRef.current = true;
        }
        const actuallyPlaying = !audio.paused && !audio.ended;
        if (actuallyPlaying && competing.current) {
          audio.pause();
          return;
        }
        setPlaying((wasPlaying) =>
          wasPlaying === actuallyPlaying ? wasPlaying : actuallyPlaying,
        );
        if (actuallyPlaying) {
          startClock();
          holdAudible();
          if ("mediaSession" in navigator)
            navigator.mediaSession.playbackState = "playing";
        }
        handleTimeUpdate();
      }}
      onPlay={({ currentTarget }) => playbackStarted(currentTarget)}
      onSeeked={({ currentTarget }) => {
        subtitleBoundaryRef.current.confirmPause(currentTarget, (ms) =>
          reanchoredSeek(currentTarget, ms),
        );
      }}
      onPause={(event) => {
        // Ignore stale events from a replaced stream or a rapid resume.
        if (preview || !event.currentTarget.paused) return;
        const paused = event.currentTarget;
        subtitleBoundaryRef.current.confirmPause(paused, (ms) =>
          reanchoredSeek(paused, ms),
        );
        handoff?.cancel();
        if (playAfterFallbackRef.current === null) {
          // An errored browser element can deliver a queued pause while
          // recovery is waiting for a token. Explicit Pause clears intent
          // directly, and native transport controls report it here.
          if (
            !recoveringRef.current ||
            !event.currentTarget.error ||
            hasNativePlayback()
          ) {
            wantPlayRef.current = false;
          }
          setPlaying(false);
        }
        stopClock();
        releaseAudible();
        sample(); // capture the exact stop position
        if (!competing.current && "mediaSession" in navigator)
          navigator.mediaSession.playbackState = "paused";
        const audio = audioRef.current;
        if (
          hasNativePlayback() &&
          !checkpointReadyRef.current &&
          nativeCheckpointMayStart(
            restoredRef.current,
            nativeAdvancedAwayRef.current,
            restoredTargetRef.current,
            audio?.readyState ?? 0,
          )
        ) {
          checkpointReadyRef.current = true;
        }
        if (
          dirtyRef.current &&
          checkpointAllowed() &&
          audio &&
          !audio.ended &&
          positionIsListeners(audio)
        ) {
          const sent = savePosition(
            audio.currentTime * 1000,
            audio.duration * 1000,
            {
              flush: true,
              observedAtMs: movedAtRef.current || Date.now(),
            },
          );
          if (sent) dirtyRef.current = false;
        }
      }}
      onEnded={() => {
        if (preview) return;
        stopPendingPlayback();
        stopClock();
        releaseAudible();
        if (sentencePreviewRef.current?.consumeEnded()) {
          if ("mediaSession" in navigator) {
            navigator.mediaSession.playbackState = "paused";
          }
          sample();
          return;
        }
        const audio = audioRef.current;
        const subtitleEnd = audio
          ? subtitleBoundaryRef.current.finishEnded(audio)
          : null;
        if (subtitleEnd !== null) {
          setCurrentMs(subtitleEnd);
          updatePositionState();
          if (checkpointAllowed()) {
            const sent = savePosition(subtitleEnd, lengthMs(audio!), {
              flush: true,
            });
            if (sent) dirtyRef.current = false;
          }
          if ("mediaSession" in navigator)
            navigator.mediaSession.playbackState = "paused";
          return;
        }
        if ("mediaSession" in navigator)
          navigator.mediaSession.playbackState = "none";
        trackerRef.current?.flush();
        trackAnalyticsEvent({
          event: "episode_playback_completed",
          properties: { source: episode.source },
        });
        // Finished — the next open, on any device, starts fresh rather than
        // resuming at the credits.
        positions.finish(posKey, (audio?.duration ?? NaN) * 1000);
        dirtyRef.current = false;
        lastGoodRef.current = null;
        pendingSeekRef.current = null;
        continueQueue(audio);
      }}
      onTrackChange={() => {
        // Native Android can advance while the WebView is frozen. Finish the
        // same bookkeeping the ordinary ended event would have done, and
        // disarm this old view's unmount checkpoint so it cannot save the new
        // track's position under the completed episode id.
        nativeAdvancedAwayRef.current = true;
        checkpointReadyRef.current = false;
        trackerRef.current?.flush();
        trackAnalyticsEvent({
          event: "episode_playback_completed",
          properties: { source: episode.source },
        });
        positions.finish(posKey, episode.durationMs);
        dirtyRef.current = false;
        lastGoodRef.current = null;
        pendingSeekRef.current = null;
        onEnded?.();
      }}
      {...metadataHandlers}
    />
  );
  return playbackElement;
}
