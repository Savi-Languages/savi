import { positions } from "../../lib/instances";
import {
  decidedUpdatedAtMs,
  followsCloud,
  openingPosition,
  resumePositionMs,
  type StoredPosition,
} from "../../lib/playbackPosition";
import { findActiveLineIndex } from "../../lib/sidecarSync";
import type { useStreamState } from "./playerAudioSource";
import type { useCheckpointState } from "./playerCheckpoints";
import type {
  usePlayerElement,
  usePlaybackSession,
} from "./playerElementState";
import type {
  useSeekState,
  usePlayerPosition,
  usePlayerTimeState,
} from "./playerPosition";
import type { usePlayerViewport } from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useCallback, useEffect, useRef } from "react";

interface CloudPlayerPositionOptions {
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  stream: Pick<ReturnType<typeof useStreamState>, "pendingSeekMs">;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "heldRestoreRef" | "pendingSeekRef" | "holdSeek" | "showSeekTarget"
  >;
  position: Pick<
    ReturnType<typeof usePlayerPosition>,
    | "planResume"
    | "logicalMs"
    | "reachable"
    | "reanchoredSeek"
    | "lengthMs"
    | "updatePositionState"
    | "flushHeldBack"
  >;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "restoredTargetRef"
    | "restoreAnchorRef"
    | "lastSampleMsRef"
    | "lastGoodRef"
    | "posKey"
    | "dirtyRef"
    | "cloudSettledRef"
    | "cloudAppliedRef"
    | "restoredRef"
    | "cloudRef"
    | "userSeekedRef"
    | "localAtOpenRef"
    | "refreshRef"
    | "seekCountRef"
    | "mountedRef"
  >;
  time: Pick<
    ReturnType<typeof usePlayerTimeState>,
    "setCurrentMs" | "currentMsRef"
  >;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setActiveIndex">;
  viewport: Pick<ReturnType<typeof usePlayerViewport>, "linesRef">;
  episode: PlayerViewProps["episode"];
  preview: boolean;
  session: Pick<ReturnType<typeof usePlaybackSession>, "cancelPreview">;
}

export function useCloudPlayerPosition({
  element,
  stream,
  seekState,
  position,
  checkpoints,
  time,
  viewState,
  viewport,
  episode,
  preview,
  session,
}: CloudPlayerPositionOptions) {
  const { audioRef } = element;
  const { pendingSeekMs } = stream;
  const { heldRestoreRef, pendingSeekRef, holdSeek, showSeekTarget } =
    seekState;
  const {
    planResume,
    logicalMs,
    reachable,
    reanchoredSeek,
    lengthMs,
    updatePositionState,
    flushHeldBack,
  } = position;
  const {
    restoredTargetRef,
    restoreAnchorRef,
    lastSampleMsRef,
    lastGoodRef,
    posKey,
    dirtyRef,
    cloudSettledRef,
    cloudAppliedRef,
    restoredRef,
    cloudRef,
    userSeekedRef,
    localAtOpenRef,
    refreshRef,
    seekCountRef,
    mountedRef,
  } = checkpoints;
  const { setCurrentMs, currentMsRef } = time;
  const { setActiveIndex } = viewState;
  const { linesRef } = viewport;
  const { cancelPreview } = session;

  // ── Cross-device resume ────────────────────────────────────────────────
  // Move the playhead to a cloud position. Only while the listener isn't
  // using this player: not after they played or seeked here, not mid-reload.
  // Returns whether it moved; when it didn't, the caller sends what was held.
  const seekToStored = useCallback(
    (saved: StoredPosition | null): boolean => {
      const audio = audioRef.current;
      // Not over a held seek of the listener's or a recovery's; a held
      // automatic restore (an older resume point waiting for the element to
      // learn more of the file) is exactly what a newer answer replaces.
      if (
        !audio ||
        audio.readyState < 1 ||
        (pendingSeekMs() !== null && !heldRestoreRef.current)
      )
        return false;
      const { target, waitForHint } = planResume(audio, saved);
      if (Math.abs(target - logicalMs(audio)) < 1000) return false;
      // Following the other device is not listening here — re-anchor. Past
      // what the element knows yet: held, applied when it gets there.
      restoredTargetRef.current = null;
      if (!waitForHint && reachable(audio, target)) {
        pendingSeekRef.current = null;
        heldRestoreRef.current = null;
        reanchoredSeek(audio, target);
      } else {
        holdSeek(target);
        heldRestoreRef.current = waitForHint ? "drive-hint" : "audio-length";
        showSeekTarget(target);
      }
      restoreAnchorRef.current = target;
      lastSampleMsRef.current = target;
      lastGoodRef.current = {
        posMs: target,
        durMs: lengthMs(audio),
        atMs: saved?.updatedAtMs ?? Date.now(),
      };
      // The stored row must match the screen: a reopen here resumes at the
      // followed spot, not at whatever this device saved before following.
      // Local only, stamped with the followed row's own time — the cloud
      // already holds it — and what was held back is superseded.
      positions.save(posKey, target, lengthMs(audio), {
        localOnly: true,
        observedAtMs: saved?.updatedAtMs ?? Date.now(),
      });
      dirtyRef.current = false;
      setCurrentMs(target);
      setActiveIndex(findActiveLineIndex(linesRef.current, target));
      updatePositionState();
      return true;
    },
    [holdSeek, pendingSeekMs, posKey, updatePositionState],
  );

  // The first cloud answer, applied once per mount — however late it is.
  // The local copy was already applied at metadata; this only moves the
  // playhead when the cloud knows a NEWER spot and the listener hasn't
  // started using the player yet.
  const applyCloudOnce = useCallback(() => {
    if (
      !cloudSettledRef.current ||
      cloudAppliedRef.current ||
      !restoredRef.current
    )
      return;
    const cloud = cloudRef.current;
    if (userSeekedRef.current) {
      cloudAppliedRef.current = true; // their choice stands
      flushHeldBack();
      return;
    }
    const audio = audioRef.current;
    if (!audio || audio.readyState < 1) return; // metadata will call again
    cloudAppliedRef.current = true;
    // Listened on past the restore point by more than a few seconds: that
    // listening is the position now, whatever arrives late. Weighed against
    // the local copy as it was at open (or the row it was built on).
    const follow = followsCloud(
      cloud,
      decidedUpdatedAtMs(localAtOpenRef.current),
      logicalMs(audio),
      restoreAnchorRef.current,
    );
    if (!(follow && seekToStored(cloud))) flushHeldBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flushHeldBack
    // reads refs + posKey
  }, [seekToStored]);

  // Back on a PAUSED player (phone in the pocket, desktop tab left open): the
  // other device may have moved on since. Ask again, and follow it if its
  // write is newer than anything this device saved — otherwise pressing Play
  // here would resume the old spot and overwrite the newer one.
  // A quick Play while that read is pending gets the first read's rules:
  // saves stay provisional, and the answer is followed within the late-answer
  // window of where this player was — not dropped because it is now playing.
  // Like the first read, a refresh that can't get an answer keeps asking,
  // and this device's saves stay provisional meanwhile (a seek is a decision
  // of its own and ends that). Cancelled on unmount.
  const refreshCancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => refreshCancelRef.current?.(), []);
  const refreshFromCloud = useCallback(() => {
    const audio = audioRef.current;
    if (
      !audio ||
      !audio.paused ||
      dirtyRef.current ||
      !restoredRef.current ||
      refreshRef.current
    )
      return;
    const pending = {
      anchorMs: logicalMs(audio),
      baseUpdatedAtMs: decidedUpdatedAtMs(
        positions.loadLocal(posKey, episode.id),
      ),
      seeks: seekCountRef.current,
    };
    refreshRef.current = pending;
    refreshCancelRef.current = positions.readUntilAnswered(posKey, (cloud) => {
      if (refreshRef.current !== pending) return;
      refreshCancelRef.current = null;
      const a = audioRef.current;
      const seeked = seekCountRef.current !== pending.seeks;
      refreshRef.current = null;
      if (!mountedRef.current || !a) return;
      const follow =
        !seeked &&
        followsCloud(
          cloud,
          pending.baseUpdatedAtMs,
          logicalMs(a),
          pending.anchorMs,
        );
      if (!(follow && seekToStored(cloud))) flushHeldBack();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flushHeldBack +
    // logicalMs read refs + posKey
  }, [posKey, episode.id, seekToStored]);

  useEffect(() => {
    cloudSettledRef.current = false;
    cloudRef.current = undefined;
    localAtOpenRef.current = positions.loadLocal(posKey, episode.id);
    // Asked until the cloud really answers; until then nothing is decided and
    // this device's saves stay provisional (on the device).
    return positions.readUntilAnswered(posKey, (cloud) => {
      cloudRef.current = cloud;
      cloudSettledRef.current = true;
      if (preview && !userSeekedRef.current && !cancelPreview.current) {
        const saved = openingPosition(localAtOpenRef.current, cloud);
        const ms = resumePositionMs(
          saved?.positionMs ?? null,
          episode.durationMs,
        );
        currentMsRef.current = ms;
        setCurrentMs(ms);
        setActiveIndex(findActiveLineIndex(linesRef.current, ms));
      }
      if (!preview) applyCloudOnce();
    });
  }, [posKey, episode.id, episode.durationMs, applyCloudOnce, preview]);
  return { applyCloudOnce, refreshFromCloud };
}
