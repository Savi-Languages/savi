import { episodeKey } from "../../lib/driveLibrary";
import { positions } from "../../lib/instances";
import { hasNativePlayback } from "../../lib/playbackElement";
import {
  decidedUpdatedAtMs,
  END_GUARD_MS,
  resumePositionMs,
  type Provisional,
  type SaveOptions,
  type StoredPosition,
  playbackDisplayDurationMs,
} from "../../lib/playbackPosition";
import { findActiveLineIndex } from "../../lib/sidecarSync";
import { useMediaPosition } from "./episodeMediaSession";
import type { useStreamState, usePlayerAudioSource } from "./playerAudioSource";
import type { useCheckpointState } from "./playerCheckpoints";
import type { usePlayerElement } from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type {
  usePlayerTranscript,
  usePlayerViewport,
} from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useDisplayPosition } from "./usePlaybackClock";
import { useCallback, useMemo, useRef, useState } from "react";

interface PlayerTimeStateOptions {
  preview: boolean;
  episode: PlayerViewProps["episode"];
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
}

export function usePlayerTimeState({
  preview,
  episode,
  transcript,
}: PlayerTimeStateOptions) {
  const { sidecar } = transcript;

  const [currentMs, setCurrentMs] = useState(() =>
    preview
      ? resumePositionMs(
          positions.loadLocal(episodeKey(episode), episode.id)?.positionMs ??
            null,
          episode.durationMs,
        )
      : 0,
  );
  const currentMsRef = useRef(currentMs);
  currentMsRef.current = currentMs;
  const [durationMs, setDurationMs] = useState(episode.durationMs);
  const transcriptDurationMs = useMemo(
    () =>
      sidecar?.lines.reduce(
        (maximum, line) => Math.max(maximum, line.endMs),
        0,
      ) ?? 0,
    [sidecar],
  );
  const knownDurationMs = playbackDisplayDurationMs(
    durationMs,
    episode.durationMs,
    transcriptDurationMs,
  );
  const unboundedDurationMs = playbackDisplayDurationMs(
    knownDurationMs,
    currentMs,
  );
  const [indexedDriveRange, setIndexedDriveRange] = useState<{
    key: string;
    durationMs: number;
  } | null>(null);
  return {
    currentMs,
    setCurrentMs,
    currentMsRef,
    durationMs,
    setDurationMs,
    transcriptDurationMs,
    knownDurationMs,
    unboundedDurationMs,
    indexedDriveRange,
    setIndexedDriveRange,
  };
}

interface SeekStateOptions {
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecarKey">;
}

export function useSeekState({ transcript }: SeekStateOptions) {
  const { sidecarKey } = transcript;

  // A recovery (`recoverAudio`) in flight — one at a time.
  const recoveringRef = useRef(false);
  // Set only on the view that owned a track when Android advanced it. That
  // retiring view must never checkpoint the successor under the old episode;
  // the freshly keyed successor view starts with this flag clear and can own
  // native time updates immediately, even though no second metadata event is
  // required from the already-ready foreground service.
  const nativeAdvancedAwayRef = useRef(false);
  // Playback clock + seek-readiness machine.
  const { showSeekTarget, shownMs, clearTarget } = useDisplayPosition();
  // wall-clock of the last throttled currentMs update
  const sampleAtRef = useRef(0);
  const persistBeforeClose = useRef<() => void>(() => {});
  // A seek held until the selected media can reach it.
  const pendingSeekRef = useRef<{ key: string; ms: number } | null>(null);
  const holdSeek = useCallback(
    (ms: number) => {
      pendingSeekRef.current = { key: sidecarKey, ms };
    },
    [sidecarKey],
  );
  // Whether `pendingSeekRef` holds an AUTOMATIC restore — the open's resume
  // point, or a followed cloud position — rather than the listener's own
  // seek or a recovery's spot. A newer cloud answer may replace an automatic
  // hold; it must never replace what the listener chose.
  const heldRestoreRef = useRef<"audio-length" | "drive-hint" | null>(null);
  return {
    recoveringRef,
    nativeAdvancedAwayRef,
    showSeekTarget,
    shownMs,
    clearTarget,
    sampleAtRef,
    persistBeforeClose,
    pendingSeekRef,
    holdSeek,
    heldRestoreRef,
  };
}

interface PlayerPositionOptions {
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef" | "competing">;
  preview: boolean;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "showSeekTarget" | "heldRestoreRef" | "recoveringRef" | "pendingSeekRef"
  >;
  activity: Pick<
    ReturnType<typeof usePlayerEngagement>,
    "engagement" | "trackerRef"
  >;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "checkpointReadyRef"
    | "restoredRef"
    | "restoreAnchorRef"
    | "lastSampleMsRef"
    | "lastGoodRef"
    | "movedAtRef"
    | "cloudAppliedRef"
    | "userSeekedRef"
    | "localAtOpenRef"
    | "refreshRef"
    | "seekCountRef"
    | "posKey"
    | "dirtyRef"
  >;
  stream: Pick<
    ReturnType<typeof useStreamState>,
    "pendingSeekMs" | "getDeclaredDriveDuration" | "streamRef"
  >;
  time: Pick<
    ReturnType<typeof usePlayerTimeState>,
    | "indexedDriveRange"
    | "unboundedDurationMs"
    | "knownDurationMs"
    | "setCurrentMs"
  >;
  source: Pick<ReturnType<typeof usePlayerAudioSource>, "audioKey">;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "driveHint" | "sidecarKey"
  >;
  episode: PlayerViewProps["episode"];
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setActiveIndex">;
  viewport: Pick<ReturnType<typeof usePlayerViewport>, "linesRef">;
}

export function usePlayerPosition({
  element,
  preview,
  seekState,
  activity,
  checkpoints,
  stream,
  time,
  source,
  transcript,
  episode,
  viewState,
  viewport,
}: PlayerPositionOptions) {
  const { audioRef, competing } = element;
  const { showSeekTarget, heldRestoreRef, recoveringRef, pendingSeekRef } =
    seekState;
  const { engagement, trackerRef } = activity;
  const {
    checkpointReadyRef,
    restoredRef,
    restoreAnchorRef,
    lastSampleMsRef,
    lastGoodRef,
    movedAtRef,
    cloudAppliedRef,
    userSeekedRef,
    localAtOpenRef,
    refreshRef,
    seekCountRef,
    posKey,
    dirtyRef,
  } = checkpoints;
  const { pendingSeekMs, getDeclaredDriveDuration, streamRef } = stream;
  const {
    indexedDriveRange,
    unboundedDurationMs,
    knownDurationMs,
    setCurrentMs,
  } = time;
  const { audioKey } = source;
  const { driveHint, sidecarKey } = transcript;
  const { setActiveIndex } = viewState;
  const { linesRef } = viewport;

  const updatePositionState = useMediaPosition(audioRef, competing, preview);

  // EVERY assignment to `currentTime` goes through here. A seek fires
  // `timeupdate`, and the next tick would otherwise measure from the old
  // position with all the wall time since the last tick — on a phone left in
  // a pocket, enough for the tracker's screen-off rule to fire every line in
  // between as heard. Ticking both clocks right before AND right after the
  // jump makes it a zero-wall-time move that neither can credit.
  const reanchoredSeek = (audio: HTMLAudioElement, toMs: number): void => {
    showSeekTarget(toMs);
    const rate = audio.playbackRate || 1;
    engagement.sample();
    trackerRef.current?.tick(audio.currentTime * 1000, {
      wallMs: Date.now(),
      rate,
    });
    audio.currentTime = toMs / 1000;
    engagement.sample();
    trackerRef.current?.tick(audio.currentTime * 1000, {
      wallMs: Date.now(),
      rate,
    });
  };

  // Is the element's position the LISTENER's? Not before metadata (it reads
  // 0), not before this mount's resume point is applied, and not while a
  // reload is pending — `load()` snaps currentTime to 0 and fires timeupdate.
  // Saving any of those would stamp 0 ("finished") with a fresh clock over
  // the real position, on every device.
  // Native playback arms its checkpoints separately (`checkpointReadyRef`): a
  // retiring view that Android advanced away from must never save the
  // successor's position under the old episode.
  const checkpointAllowed = (): boolean =>
    !hasNativePlayback() || checkpointReadyRef.current;
  const positionIsListeners = (audio: HTMLAudioElement): boolean =>
    restoredRef.current &&
    audio.readyState >= 1 /* HAVE_METADATA */ &&
    pendingSeekMs() === null &&
    !audio.error;

  // Where playback logically is, for the follow decisions: a held automatic
  // restore is where the open put the listener, even while the element —
  // which may know only the first fragments yet — still reads 0.
  const logicalMs = (audio: HTMLAudioElement): number => {
    const pending = pendingSeekMs();
    return heldRestoreRef.current && pending !== null
      ? pending
      : audio.currentTime * 1000;
  };

  // The episode's length as the library knows it. A fragmented MP4 without an
  // up-front index (everything before 0.76.6, until migrated) reveals its
  // length to the element only as fragments arrive — 0:30, then 1:30, … — and
  // the element clamps every seek to that. The library's figure is what the
  // seek bar and the resume rules go by; a position past what the element
  // knows yet is HELD (`pendingSeekRef`) and applied when it gets there.
  const indexedDriveDurationMs =
    indexedDriveRange?.key === audioKey ? indexedDriveRange.durationMs : null;
  const displayedDurationMs = indexedDriveDurationMs ?? unboundedDurationMs;

  const elementDurationMs = (audio: HTMLAudioElement): number =>
    Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration * 1000
      : 0;
  const lengthMs = (audio: HTMLAudioElement): number =>
    Math.max(
      elementDurationMs(audio),
      knownDurationMs,
      driveHint.current?.key === sidecarKey ? driveHint.current.floorMs : 0,
    );
  const resumeLengthMs = (audio: HTMLAudioElement): number =>
    getDeclaredDriveDuration() ?? lengthMs(audio);
  const awaitingDriveHint = () =>
    episode.source === "drive" &&
    streamRef.current?.usesDurationHint() === true &&
    (driveHint.current?.key !== sidecarKey || !driveHint.current.settled);
  const planResume = (
    audio: HTMLAudioElement,
    saved: StoredPosition | null,
  ) => {
    const position = saved?.positionMs ?? null;
    const target = resumePositionMs(position, resumeLengthMs(audio));
    if (target > 0 || !awaitingDriveHint()) {
      return { target, waitForHint: false };
    }
    // Recheck the end guard when the legacy stream's sidecar arrives.
    const tentative = resumePositionMs(position, 0);
    return { target: tentative, waitForHint: tentative > 0 };
  };
  const reachable = (audio: HTMLAudioElement, ms: number): boolean =>
    audio.readyState >= 1 && ms <= elementDurationMs(audio);

  // Apply a held position once the element can reach it — or drop it once the
  // whole file is read and it lies past the end (the library overstated the
  // length): start fresh, like `resumePositionMs` for a spot past the end.
  const applyHeldSeek = (audio: HTMLAudioElement): void => {
    const held = pendingSeekMs();
    // Not before the open's own restore: a seek made while the episode was
    // still opening IS that restore, and onLoadedMetadata applies it. Chrome
    // fires durationchange (with readiness already up) BEFORE loadedmetadata
    // when a stream gets its init segment; consuming the hold here left
    // onLoadedMetadata thinking nothing was held, and it restored the saved
    // spot over the listener's seek.
    if (
      held === null ||
      !restoredRef.current ||
      audio.readyState < 1 ||
      recoveringRef.current
    )
      return;
    const needsDriveHint = heldRestoreRef.current === "drive-hint";
    if (needsDriveHint && awaitingDriveHint()) return;
    const canReach = reachable(audio, held);
    if (!canReach) {
      const b = audio.buffered;
      const fullyRead =
        b.length > 0 &&
        b.end(b.length - 1) * 1000 >= elementDurationMs(audio) - 50;
      if (!fullyRead || awaitingDriveHint()) return;
    }
    const shouldSeek = canReach
      ? !needsDriveHint || resumePositionMs(held, resumeLengthMs(audio)) > 0
      : held < elementDurationMs(audio) - END_GUARD_MS;
    pendingSeekRef.current = null;
    heldRestoreRef.current = null;
    // The element may still report the old position until audio lands.
    const at = shouldSeek ? held : audio.currentTime * 1000;
    if (shouldSeek) {
      reanchoredSeek(audio, held);
    } else if (needsDriveHint && restoreAnchorRef.current === held) {
      restoreAnchorRef.current = 0;
    }
    lastSampleMsRef.current = at;
    lastGoodRef.current = {
      posMs: at,
      durMs: lengthMs(audio),
      atMs: movedAtRef.current || Date.now(),
    };
    setCurrentMs(at);
    setActiveIndex(findActiveLineIndex(linesRef.current, at));
    updatePositionState();
  };

  // While a cloud answer is undecided — the first read, or a refresh read —
  // and the listener hasn't seeked since it started, what a decision would
  // be measured against. Null once decided.
  const undecided = (): Provisional | null => {
    if (!cloudAppliedRef.current && !userSeekedRef.current) {
      return {
        anchorMs: restoreAnchorRef.current,
        baseUpdatedAtMs: decidedUpdatedAtMs(localAtOpenRef.current),
      };
    }
    const r = refreshRef.current;
    if (r && seekCountRef.current === r.seeks)
      return { anchorMs: r.anchorMs, baseUpdatedAtMs: r.baseUpdatedAtMs };
    return null;
  };

  // Until the pending answer is DECIDED (followed or not), this device's
  // position stays on this device, marked provisional. Sent earlier — a quick
  // Play during a slow read — it would reach the cloud stamped "now" before
  // the follow decision, beat the other device's position, and survive the
  // follow; kept as a plain local row it would win the same race on the next
  // open. Returns whether the write went to the cloud too, i.e. whether the
  // caller may clear `dirtyRef`.
  const savePosition = (
    posMs: number,
    durMs: number,
    opts: SaveOptions,
  ): boolean => {
    const provisional = undecided();
    positions.save(posKey, posMs, durMs, {
      ...opts,
      ...(provisional ? { provisional } : {}),
    });
    return provisional === null;
  };

  // The decision just landed without following: send what this device held
  // back meanwhile — or, if nothing moved, make the provisional row this
  // device opened on (left before its answer) an ordinary one.
  const flushHeldBack = (): void => {
    const good = lastGoodRef.current;
    if (dirtyRef.current && good) {
      positions.save(posKey, good.posMs, good.durMs, {
        flush: true,
        observedAtMs: good.atMs,
      });
      dirtyRef.current = false;
      return;
    }
    const cur = positions.loadLocal(posKey, episode.id);
    if (cur?.provisional) {
      positions.save(posKey, cur.positionMs, cur.durationMs, {
        flush: true,
        observedAtMs: cur.updatedAtMs,
      });
    }
  };
  return {
    updatePositionState,
    reanchoredSeek,
    checkpointAllowed,
    positionIsListeners,
    logicalMs,
    indexedDriveDurationMs,
    displayedDurationMs,
    lengthMs,
    planResume,
    reachable,
    applyHeldSeek,
    savePosition,
    flushHeldBack,
  };
}
