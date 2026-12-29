import {
  findActiveLineIndex,
  nextLineStart,
  prevLineStart,
} from "../../lib/sidecarSync";
import type { useStreamState } from "./playerAudioSource";
import type { useCheckpointState } from "./playerCheckpoints";
import type {
  usePlayerElement,
  usePlaybackSession,
} from "./playerElementState";
import type {
  usePlayerTimeState,
  useSeekState,
  usePlayerPosition,
} from "./playerPosition";
import type {
  usePlayerViewport,
  usePlayerTranscript,
} from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import { useScrubber } from "./useScrubber";
import { useCallback } from "react";

interface PlayerSeekingOptions {
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  stream: Pick<ReturnType<typeof useStreamState>, "getDeclaredDriveDuration">;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "userSeekedRef"
    | "seekCountRef"
    | "dirtyRef"
    | "movedAtRef"
    | "restoredTargetRef"
  >;
  time: Pick<
    ReturnType<typeof usePlayerTimeState>,
    "currentMsRef" | "setCurrentMs" | "currentMs"
  >;
  preview: boolean;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "showSeekTarget" | "pendingSeekRef" | "holdSeek" | "heldRestoreRef"
  >;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "subtitleBoundaryRef" | "sentencePreviewRef"
  >;
  viewport: Pick<
    ReturnType<typeof usePlayerViewport>,
    "linesRef" | "scrollToLine"
  >;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setActiveIndex">;
  position: Pick<
    ReturnType<typeof usePlayerPosition>,
    | "reachable"
    | "reanchoredSeek"
    | "updatePositionState"
    | "indexedDriveDurationMs"
  >;
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "transportLines">;
}

export function usePlayerSeeking({
  element,
  stream,
  checkpoints,
  time,
  preview,
  seekState,
  session,
  viewport,
  viewState,
  position,
  transcript,
}: PlayerSeekingOptions) {
  const { audioRef } = element;
  const { getDeclaredDriveDuration } = stream;
  const {
    userSeekedRef,
    seekCountRef,
    dirtyRef,
    movedAtRef,
    restoredTargetRef,
  } = checkpoints;
  const { currentMsRef, setCurrentMs, currentMs } = time;
  const { showSeekTarget, pendingSeekRef, holdSeek, heldRestoreRef } =
    seekState;
  const { subtitleBoundaryRef, sentencePreviewRef } = session;
  const { linesRef, scrollToLine } = viewport;
  const { setActiveIndex } = viewState;
  const {
    reachable,
    reanchoredSeek,
    updatePositionState,
    indexedDriveDurationMs,
  } = position;
  const { transportLines } = transcript;

  // ── Controls ───────────────────────────────────────────────────────────

  const seekToMs = useCallback(
    (requestedMs: number) => {
      const audio = audioRef.current;
      const ms = Math.min(
        requestedMs,
        getDeclaredDriveDuration() ?? requestedMs,
      );
      userSeekedRef.current = true;
      seekCountRef.current += 1;
      currentMsRef.current = ms;
      if (!preview) dirtyRef.current = true;
      showSeekTarget(ms);
      movedAtRef.current = Date.now();
      if (audio) subtitleBoundaryRef.current.clear(audio);
      sentencePreviewRef.current?.cancel();
      restoredTargetRef.current = null;
      // Optimistic UI update regardless of readiness.
      setCurrentMs(ms);
      const index = findActiveLineIndex(linesRef.current, ms);
      setActiveIndex(index);
      // A direct seek is an explicit request to move through the episode, so
      // reveal its subtitle immediately. Do this independently of the normal
      // active-line effect: React may see the same index (or be inside the
      // short manual-scroll hold) and otherwise leave the target off-screen.
      requestAnimationFrame(() => scrollToLine(index));
      // Setting currentTime before metadata is loaded silently no-ops / clamps
      // in most browsers; defer the seek to onLoadedMetadata when not ready.
      if (audio && reachable(audio, ms)) {
        // Never measured as listening — in either direction, and even when a
        // stall follows (the seek's own timeupdate waits for data).
        pendingSeekRef.current = null;
        reanchoredSeek(audio, ms);
        updatePositionState();
      } else {
        // Before metadata, or past what the element knows of the length yet:
        // held, applied on metadata / as the length grows.
        holdSeek(ms);
        heldRestoreRef.current = null;
      }
    },
    [
      getDeclaredDriveDuration,
      holdSeek,
      preview,
      scrollToLine,
      updatePositionState,
    ],
  );

  const { seekBarPositionMs, range } = useScrubber(
    currentMs,
    indexedDriveDurationMs,
    seekToMs,
  );

  const goPrev = useCallback(() => {
    const t = prevLineStart(
      transportLines,
      preview
        ? currentMsRef.current
        : (audioRef.current?.currentTime ?? 0) * 1000,
    );
    if (t !== null) seekToMs(t);
  }, [preview, seekToMs, transportLines]);

  const goNext = useCallback(() => {
    const t = nextLineStart(
      transportLines,
      preview
        ? currentMsRef.current
        : (audioRef.current?.currentTime ?? 0) * 1000,
    );
    if (t !== null) seekToMs(t);
  }, [preview, seekToMs, transportLines]);
  return { seekToMs, seekBarPositionMs, range, goPrev, goNext };
}
