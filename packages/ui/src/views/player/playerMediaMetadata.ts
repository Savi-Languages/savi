import { positions } from "../../lib/instances";
import {
  playbackResumeCheckpoint,
  PlaybackElement,
} from "../../lib/playbackElement";
import { wasInterrupted } from "../../lib/playbackHandoff";
import {
  openingPosition,
  playbackDisplayDurationMs,
  resolveResumePositionMs,
} from "../../lib/playbackPosition";
import { fault, toSaviError } from "../../lib/saviError";
import type { useStreamState, usePlayerAudioSource } from "./playerAudioSource";
import type { useCheckpointState } from "./playerCheckpoints";
import type { useCloudPlayerPosition } from "./playerCloudPosition";
import type {
  usePlaybackSession,
  usePlayerSpeedAndPreview,
  usePlayerElement,
  usePlaybackIntent,
} from "./playerElementState";
import type {
  usePlayerTimeState,
  useSeekState,
  usePlayerPosition,
} from "./playerPosition";
import type { usePlayerTransport } from "./playerTransport";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";

interface MetadataHandlersOptions {
  preview: boolean;
  autoPlay: boolean;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    | "cancelPreview"
    | "autoStartedRef"
    | "sentencePreviewRef"
    | "subtitleBoundaryRef"
    | "nativeTakeover"
    | "wantPlayRef"
  >;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "setAudioError" | "setError" | "setPlaying"
  >;
  episode: PlayerViewProps["episode"];
  time: Pick<
    ReturnType<typeof usePlayerTimeState>,
    "transcriptDurationMs" | "setDurationMs" | "setCurrentMs"
  >;
  speedState: Pick<ReturnType<typeof usePlayerSpeedAndPreview>, "speed">;
  stream: Pick<ReturnType<typeof useStreamState>, "pendingSeekMs">;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "heldRestoreRef" | "pendingSeekRef" | "holdSeek"
  >;
  position: Pick<
    ReturnType<typeof usePlayerPosition>,
    | "reachable"
    | "reanchoredSeek"
    | "applyHeldSeek"
    | "planResume"
    | "lengthMs"
    | "updatePositionState"
  >;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "restoredTargetRef"
    | "restoredRef"
    | "restoreAnchorRef"
    | "userSeekedRef"
    | "checkpointReadyRef"
    | "posKey"
    | "cloudSettledRef"
    | "cloudRef"
    | "cloudAppliedRef"
    | "lastSampleMsRef"
    | "lastGoodRef"
  >;
  element: Pick<ReturnType<typeof usePlayerElement>, "competing">;
  transport: Pick<ReturnType<typeof usePlayerTransport>, "playOwner">;
  cloud: Pick<ReturnType<typeof useCloudPlayerPosition>, "applyCloudOnce">;
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "playAfterFallbackRef" | "expireSleepTimer" | "stopGeneration"
  >;
  source: Pick<ReturnType<typeof usePlayerAudioSource>, "sourceGenRef">;
}

export function createMetadataHandlers({
  preview,
  autoPlay,
  session,
  viewState,
  episode,
  time,
  speedState,
  stream,
  seekState,
  position,
  checkpoints,
  element,
  transport,
  cloud,
  intent,
  source,
}: MetadataHandlersOptions) {
  const {
    cancelPreview,
    autoStartedRef,
    sentencePreviewRef,
    subtitleBoundaryRef,
    nativeTakeover,
    wantPlayRef,
  } = session;
  const { setAudioError, setError, setPlaying } = viewState;
  const { transcriptDurationMs, setDurationMs, setCurrentMs } = time;
  const { speed } = speedState;
  const { pendingSeekMs } = stream;
  const { heldRestoreRef, pendingSeekRef, holdSeek } = seekState;
  const {
    reachable,
    reanchoredSeek,
    applyHeldSeek,
    planResume,
    lengthMs,
    updatePositionState,
  } = position;
  const {
    restoredTargetRef,
    restoredRef,
    restoreAnchorRef,
    userSeekedRef,
    checkpointReadyRef,
    posKey,
    cloudSettledRef,
    cloudRef,
    cloudAppliedRef,
    lastSampleMsRef,
    lastGoodRef,
  } = checkpoints;
  const { competing } = element;
  const { playOwner } = transport;
  const { applyCloudOnce } = cloud;
  const { playAfterFallbackRef, expireSleepTimer, stopGeneration } = intent;
  const { sourceGenRef } = source;

  const metadataHandlers: Pick<
    import("react").ComponentProps<typeof PlaybackElement>,
    "onLoadedMetadata" | "onDurationChange" | "onProgress" | "onNativeAdopt"
  > = {
    onLoadedMetadata: (event) => {
      const audio = event.currentTarget;
      if (preview && !cancelPreview.current) return;
      setAudioError(null);
      const reported = audio.duration * 1000;
      const durMs = playbackDisplayDurationMs(
        reported,
        episode.durationMs,
        transcriptDurationMs,
      );
      setDurationMs(durMs);
      audio.playbackRate = speed;
      const pending = pendingSeekMs();
      if (pending !== null) {
        // A user seek that arrived before metadata was ready, or the
        // position a recovery reload is restoring — apply it now (or hold
        // it until the element can reach it). It IS the listener's
        // position, so it also counts as the restore.
        const to = pending;
        const needsDriveHint = heldRestoreRef.current === "drive-hint";
        if (!needsDriveHint && reachable(audio, to)) {
          pendingSeekRef.current = null;
          heldRestoreRef.current = null;
          restoredTargetRef.current = to;
          reanchoredSeek(audio, to);
        }
        if (!restoredRef.current) restoreAnchorRef.current = to;
        restoredRef.current = true;
        if (needsDriveHint) applyHeldSeek(audio);
      } else if (preview) {
        return;
      } else if (autoPlay && !competing.current && !autoStartedRef.current) {
        // Reached from the previous episode: start this one at its
        // beginning, never at a stale saved resume point — nor at one the
        // cloud answers with later, so this counts as the listener's seek.
        restoredRef.current = true;
        userSeekedRef.current = true;
        restoreAnchorRef.current = 0;
        checkpointReadyRef.current = true;
        autoStartedRef.current = true;
        sentencePreviewRef.current?.cancel();
        subtitleBoundaryRef.current.clear(audio);
        audio.currentTime = 0;
        void audio.play().catch((error: unknown) => {
          const detail =
            error instanceof Error
              ? `${error.name}: ${error.message}`
              : String(error);
          setError(
            fault({
              component: "ui.playerView",
              code: "playback_failed",
              detail: `Couldn't start the next episode: ${detail}`,
            }),
          );
        });
      } else if (!restoredRef.current) {
        // Otherwise resume where this episode was left off (once per
        // mount): the newer of local and cloud if the cloud has already
        // answered, else the local copy now — `applyCloudOnce` follows a
        // later answer that knows a newer spot. A native checkpoint beats
        // both: it is what this device actually played while the WebView
        // was frozen, so no late answer may move it either.
        restoredRef.current = true;
        const nativeCheckpoint = playbackResumeCheckpoint(audio);
        const local = positions.loadLocal(posKey, episode.id);
        const decided = cloudSettledRef.current;
        const saved = decided
          ? openingPosition(local, cloudRef.current)
          : local;
        if (decided) cloudAppliedRef.current = true;
        // Judged against the episode's known length: the element may know
        // only the first fragments of it yet, and a spot past THAT is not
        // "finished", it is "not loaded yet".
        const { target, waitForHint } =
          nativeCheckpoint === null
            ? planResume(audio, saved)
            : {
                target: resolveResumePositionMs(
                  nativeCheckpoint,
                  saved?.positionMs ?? null,
                  lengthMs(audio),
                ),
                waitForHint: false,
              };
        // Resuming a provisional row (left before its answer): keep its
        // anchor, so the decision this mount makes is the one it would have.
        restoreAnchorRef.current =
          nativeCheckpoint === null
            ? (saved?.provisional?.anchorMs ?? target)
            : target;
        if (nativeCheckpoint !== null) {
          userSeekedRef.current = true;
          positions.save(posKey, target, lengthMs(audio));
        } else if (decided && local?.provisional) {
          // That decision is made now: store the winner as an ordinary row.
          if (saved === local) {
            positions.save(posKey, local.positionMs, local.durationMs, {
              flush: true,
              observedAtMs: local.updatedAtMs,
            });
          } else if (saved) {
            positions.save(posKey, saved.positionMs, saved.durationMs, {
              localOnly: true,
              observedAtMs: saved.updatedAtMs,
            });
          }
        }
        if (target > 0) {
          if (!waitForHint && reachable(audio, target)) {
            restoredTargetRef.current = target;
            reanchoredSeek(audio, target);
          } else {
            holdSeek(target);
            heldRestoreRef.current = waitForHint
              ? "drive-hint"
              : "audio-length";
          }
          setCurrentMs(target);
        } else {
          checkpointReadyRef.current = true;
        }
      }
      if (preview) return;
      if (nativeTakeover.current) playOwner(audio);
      lastSampleMsRef.current = audio.currentTime * 1000;
      lastGoodRef.current = {
        posMs: audio.currentTime * 1000,
        durMs,
        atMs: Date.now(),
      };
      updatePositionState();
      applyCloudOnce();
      if (playAfterFallbackRef.current) expireSleepTimer();
      const resume = playAfterFallbackRef.current;
      playAfterFallbackRef.current = null;
      if (resume) {
        const source = sourceGenRef.current;
        const generation = stopGeneration.current;
        void audio.play().catch((e: unknown) => {
          if (
            source !== sourceGenRef.current ||
            generation !== stopGeneration.current ||
            !audio.paused ||
            audio.error
          )
            return;
          wantPlayRef.current = false;
          setPlaying(false);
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
    onDurationChange: (event) => {
      const seconds = event.currentTarget.duration;
      if (Number.isFinite(seconds) && seconds > 0) {
        setDurationMs(seconds * 1000);
        updatePositionState();
        applyHeldSeek(event.currentTarget);
      }
    },
    onProgress: (event) => {
      if (!preview || cancelPreview.current) applyHeldSeek(event.currentTarget);
    },
    onNativeAdopt: (audio) => {
      // Native already crossed the episode boundary (or retained this
      // recording while its view was away). Never restart a playing track,
      // or override a sleep/user pause that happened before React caught up.
      restoredRef.current = true;
      restoredTargetRef.current = null;
      checkpointReadyRef.current = true;
      autoStartedRef.current = true;
      userSeekedRef.current = true;
      setDurationMs(
        playbackDisplayDurationMs(
          audio.duration * 1000,
          episode.durationMs,
          transcriptDurationMs,
        ),
      );
      setCurrentMs(audio.currentTime * 1000);
      updatePositionState();
    },
  };
  return { metadataHandlers };
}
