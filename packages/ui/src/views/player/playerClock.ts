import { playbackCheckpointDue } from "../../lib/playbackPosition";
import { findActiveLineIndex } from "../../lib/sidecarSync";
import type { useCheckpointState } from "./playerCheckpoints";
import type {
  usePlayerElement,
  usePlaybackSession,
} from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type {
  usePlayerTimeState,
  usePlayerPosition,
  useSeekState,
} from "./playerPosition";
import type {
  usePlayerViewport,
  usePlayerTranscript,
} from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import { usePlaybackClock } from "./usePlaybackClock";
import { useCallback } from "react";

interface PlayerClockOptions {
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "sentencePreviewRef" | "subtitleBoundaryRef"
  >;
  activity: Pick<
    ReturnType<typeof usePlayerEngagement>,
    "engagement" | "trackerRef"
  >;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "restoredTargetRef"
    | "checkpointReadyRef"
    | "restoreAnchorRef"
    | "refreshRef"
    | "lastSampleMsRef"
    | "dirtyRef"
    | "movedAtRef"
    | "lastGoodRef"
    | "lastSaveRef"
    | "lastSavedPosRef"
    | "posKey"
  >;
  time: Pick<ReturnType<typeof usePlayerTimeState>, "setCurrentMs">;
  position: Pick<
    ReturnType<typeof usePlayerPosition>,
    | "reanchoredSeek"
    | "updatePositionState"
    | "positionIsListeners"
    | "checkpointAllowed"
    | "savePosition"
  >;
  viewport: Pick<
    ReturnType<typeof usePlayerViewport>,
    "condensedRef" | "linesRef"
  >;
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "skipSilenceRef">;
  seekState: Pick<ReturnType<typeof useSeekState>, "shownMs" | "sampleAtRef">;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setActiveIndex">;
}

export function usePlayerClock({
  element,
  session,
  activity,
  checkpoints,
  time,
  position,
  viewport,
  transcript,
  seekState,
  viewState,
}: PlayerClockOptions) {
  const { audioRef } = element;
  const { sentencePreviewRef, subtitleBoundaryRef } = session;
  const { engagement, trackerRef } = activity;
  const {
    restoredTargetRef,
    checkpointReadyRef,
    restoreAnchorRef,
    refreshRef,
    lastSampleMsRef,
    dirtyRef,
    movedAtRef,
    lastGoodRef,
    lastSaveRef,
    lastSavedPosRef,
    posKey,
  } = checkpoints;
  const { setCurrentMs } = time;
  const {
    reanchoredSeek,
    updatePositionState,
    positionIsListeners,
    checkpointAllowed,
    savePosition,
  } = position;
  const { condensedRef, linesRef } = viewport;
  const { skipSilenceRef } = transcript;
  const { shownMs, sampleAtRef } = seekState;
  const { setActiveIndex } = viewState;

  // One clock sample: drive the tracker + active line every call, but throttle
  // the seek-bar/time re-render (and resume save) to ~10 Hz since re-rendering
  // the large transcript every frame is wasteful. Called by both the rAF loop
  // (smooth, foreground) and the native timeupdate (coarse, survives a
  // backgrounded tab where rAF is paused).
  const sample = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    sentencePreviewRef.current?.tick();
    // Engaged time (SV-21). Sampled here as well as on the clock's own
    // interval: backgrounded audio is the whole point of `relisten`, and iOS
    // Safari can freeze a hidden tab's timers while the media pipeline keeps
    // firing. Extra ticks are free — credit comes from the delta, not the
    // count.
    engagement.sample();
    const tMs = audio.currentTime * 1000;
    const restoredTarget = restoredTargetRef.current;
    if (restoredTarget !== null) {
      // Some Chromium/WebKit media pipelines accept a seek at metadata time
      // and then reset it to zero while the remaining headers settle. Keep the
      // saved target visible and reapply it once the element is seekable. Only
      // a position BEHIND the target is that reset: past it, the seek took and
      // playback has simply moved on.
      if (tMs <= restoredTarget - 1000) {
        setCurrentMs(restoredTarget);
        if (audio.readyState >= 1) audio.currentTime = restoredTarget / 1000;
        return;
      }
      restoredTargetRef.current = null;
      checkpointReadyRef.current = true;
    }
    const subtitleEnd = subtitleBoundaryRef.current.stopIfReached(
      audio,
      (endMs) => reanchoredSeek(audio, endMs),
    );
    if (subtitleEnd !== null) {
      setCurrentMs(subtitleEnd);
      updatePositionState();
      return;
    }
    // Play-time condensation: jump long non-dialogue stretches when the
    // toggle is on. Runs off the same sample loop as everything else, so it
    // also works in a backgrounded tab (timeupdate keeps firing while audio
    // plays). Guarded on `playing` so scrubbing a paused episode never
    // fights the user's finger.
    const clock = { wallMs: Date.now(), rate: audio.playbackRate || 1 };
    if (
      condensedRef.current &&
      !sentencePreviewRef.current?.isActive() &&
      !audio.paused &&
      !audio.ended
    ) {
      const target = skipSilenceRef.current(tMs);
      if (target !== null) {
        // Skipped, not listened: move the late-answer anchors with the jump.
        restoreAnchorRef.current += target - tMs;
        if (refreshRef.current) refreshRef.current.anchorMs += target - tMs;
        trackerRef.current?.tick(tMs, clock);
        // Never measured as listening by either clock.
        reanchoredSeek(audio, target);
        return; // next timeupdate re-samples from the landing point
      }
    }
    trackerRef.current?.tick(tMs, clock);
    const displayMs = shownMs(audio, tMs);
    setActiveIndex((prev) => {
      const idx = findActiveLineIndex(linesRef.current, displayMs);
      return prev === idx ? prev : idx;
    });
    const now = Date.now();
    const sampleDue = now - sampleAtRef.current >= 100;
    // A resumed WebView can deliver several ticks and a pause together.
    // Once paused, there's no next tick to correct a throttled timestamp.
    if (sampleDue || audio.paused) setCurrentMs(displayMs);
    if (sampleDue) {
      sampleAtRef.current = now;
      updatePositionState();
      const prevMs = lastSampleMsRef.current;
      lastSampleMsRef.current = tMs;
      // Moved = played FORWARD while the position is really the listener's.
      // Not |Δ|: a reload's `load()` snaps to 0 and its queued timeupdate can
      // land after `play()` (paused === false) — that backward jump is not
      // listening, and counting it stamped a stale spot "now" over a newer
      // one from the other device. Backward USER seeks set dirty themselves
      // (`seekToMs`).
      if (
        !audio.paused &&
        !audio.ended &&
        prevMs !== null &&
        tMs - prevMs >= 50 &&
        positionIsListeners(audio)
      ) {
        dirtyRef.current = true;
        movedAtRef.current = now;
      }
      if (positionIsListeners(audio) && checkpointAllowed()) {
        lastGoodRef.current = {
          posMs: tMs,
          durMs: audio.duration * 1000,
          atMs: movedAtRef.current || now,
        };
        if (
          dirtyRef.current &&
          playbackCheckpointDue(tMs, now, lastSaveRef.current) &&
          lastSavedPosRef.current !== tMs
        ) {
          lastSaveRef.current = now;
          lastSavedPosRef.current = tMs;
          savePosition(tMs, audio.duration * 1000, {
            observedAtMs: movedAtRef.current || now,
          });
        }
      }
    }
  }, [posKey, updatePositionState]);

  const handleTimeUpdate = useCallback(() => {
    sentencePreviewRef.current?.tick(true);
    sample();
  }, [sample]);

  const { startClock, stopClock } = usePlaybackClock(sample);
  return { sample, handleTimeUpdate, startClock, stopClock };
}
