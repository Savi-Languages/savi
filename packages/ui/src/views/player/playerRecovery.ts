import { recoveryPositionMs } from "../../lib/audioRecovery";
import { primeServiceWorkerToken } from "../../lib/audioSource";
import { registerRelistenStop } from "../../lib/nowPlaying";
import { wasInterrupted } from "../../lib/playbackHandoff";
import { toSaviError } from "../../lib/saviError";
import type { usePlayerAudioSource, useStreamState } from "./playerAudioSource";
import type { useCheckpointState } from "./playerCheckpoints";
import type {
  usePlayerElement,
  usePlaybackSession,
  usePlaybackIntent,
} from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type { useSeekState, usePlayerTimeState } from "./playerPosition";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useCallback, useLayoutEffect } from "react";

interface PlayerRecoveryOptions {
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "audioRef" | "competing" | "audioBlocked"
  >;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    | "recoveringRef"
    | "pendingSeekRef"
    | "nativeAdvancedAwayRef"
    | "holdSeek"
    | "heldRestoreRef"
    | "showSeekTarget"
    | "persistBeforeClose"
  >;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "wantPlayRef" | "sentencePreviewRef" | "autoStartedRef"
  >;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "setPlaying" | "setAudioError"
  >;
  source: Pick<ReturnType<typeof usePlayerAudioSource>, "sourceGenRef">;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    "lastGoodRef" | "mountedRef" | "posKey" | "restoredRef"
  >;
  time: Pick<ReturnType<typeof usePlayerTimeState>, "currentMsRef">;
  stream: Pick<ReturnType<typeof useStreamState>, "streamRef">;
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "expireSleepTimer" | "stopPendingPlayback"
  >;
  preview: boolean;
  autoPlay: boolean;
  minimized: boolean;
  handoff: PlayerViewProps["handoff"];
  activity: Pick<ReturnType<typeof usePlayerEngagement>, "engagement">;
}

export function usePlayerRecovery({
  element,
  seekState,
  session,
  viewState,
  source,
  checkpoints,
  time,
  stream,
  intent,
  preview,
  autoPlay,
  minimized,
  handoff,
  activity,
}: PlayerRecoveryOptions) {
  const { audioRef, competing, audioBlocked } = element;
  const {
    recoveringRef,
    pendingSeekRef,
    nativeAdvancedAwayRef,
    holdSeek,
    heldRestoreRef,
    showSeekTarget,
    persistBeforeClose,
  } = seekState;
  const { wantPlayRef, sentencePreviewRef, autoStartedRef } = session;
  const { setPlaying, setAudioError } = viewState;
  const { sourceGenRef } = source;
  const { lastGoodRef, mountedRef, posKey, restoredRef } = checkpoints;
  const { currentMsRef } = time;
  const { streamRef } = stream;
  const { expireSleepTimer, stopPendingPlayback } = intent;
  const { engagement } = activity;

  // Reload a failed <audio> element in place: re-hand the service worker its
  // Drive token (a killed worker forgets it — see swDriveToken.ts), `load()`
  // again, and resume where it was. Without this an errored element stays
  // errored and every play() rejects with NotSupportedError until remount.
  const recoverAudio = useCallback(
    async (andPlay: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      // One at a time: a second tap / lock-screen play / auto-retry during the
      // await would `load()` again and abort the first `play()`.
      if (recoveringRef.current) return;
      recoveringRef.current = true;
      wantPlayRef.current = andPlay;
      if (!andPlay) setPlaying(false);
      const generation = sourceGenRef.current;
      let reloaded = false;
      try {
        // Where the listener was. The element reads 0 after an early failure;
        // fall back to the last position known to be theirs, then the UI's.
        const at = recoveryPositionMs(
          audio.currentTime * 1000,
          lastGoodRef.current?.posMs ?? currentMsRef.current,
        );
        setAudioError(null);
        try {
          await primeServiceWorkerToken();
        } catch {
          // The worker can still pull a token itself; let the load decide.
        }
        // Left the player during the wait: a detached <audio> with a src
        // still plays, and nothing on screen could stop it.
        if (
          !mountedRef.current ||
          audioRef.current !== audio ||
          sourceGenRef.current !== generation ||
          !audio.isConnected
        )
          return;
        if (at !== null) {
          holdSeek(at);
          heldRestoreRef.current = null;
          showSeekTarget(at); // the reload snaps the element to 0 meanwhile
        }
        // A MediaSource URL can't be reloaded: the stream starts a fresh one.
        if (streamRef.current) streamRef.current.restart();
        else audio.load();
        reloaded = true;
      } finally {
        // Released as soon as the reload is issued — NOT after `play()`: a
        // network error after metadata never settles the pending play
        // promise, and a guard held across it would block every later
        // Retry and Play for the rest of the mount.
        recoveringRef.current = false;
      }
      if (reloaded && wantPlayRef.current && !expireSleepTimer()) {
        await audio.play().catch((e: unknown) => {
          if (audio.error) return; // onError reports it
          // A newer load() superseding this one is not a failure to show.
          if (wasInterrupted(e)) return;
          setAudioError(
            toSaviError(e, {
              component: "ui.playerView",
              code: "playback_failed",
            }),
          );
        });
      }
    },
    [expireSleepTimer, holdSeek],
  );

  const pausePlayback = useCallback(() => {
    const audio = audioRef.current;
    const pending = wantPlayRef.current;
    stopPendingPlayback();
    sentencePreviewRef.current?.cancel();
    if (audio && (pending || !audio.paused)) audio.pause();
  }, [stopPendingPlayback]);

  useLayoutEffect(() => {
    if (preview) return;
    const stop = () => {
      handoff?.cancel();
      persistBeforeClose.current();
      pausePlayback();
    };
    const unregister = registerRelistenStop(stop);
    const unregisterOwner = handoff?.registerOwner(stop, {
      key: posKey,
      read() {
        if (nativeAdvancedAwayRef.current) return;
        if (pendingSeekRef.current) return pendingSeekRef.current.ms;
        const audio = audioRef.current;
        if (audio?.ended) return 0;
        if (!restoredRef.current || !audio || audio.error || !audio.readyState)
          return lastGoodRef.current?.posMs;
        return audio.currentTime * 1000;
      },
    });
    return () => {
      unregister();
      unregisterOwner?.();
    };
  }, [handoff, pausePlayback, posKey, preview]);

  useLayoutEffect(() => {
    competing.current = audioBlocked;
    if (audioBlocked) {
      if (!preview) handoff?.cancel();
      if (autoPlay) autoStartedRef.current = true;
      pausePlayback();
    }
    engagement.sample();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest inputs
  }, [audioBlocked, autoPlay, handoff, minimized, pausePlayback, preview]);
  return { recoverAudio, pausePlayback };
}
