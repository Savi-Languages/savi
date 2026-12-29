import { episodeKey } from "../../lib/driveLibrary";
import { type StoredPosition } from "../../lib/playbackPosition";
import type { usePlayerElement } from "./playerElementState";
import type { usePlayerPosition, useSeekState } from "./playerPosition";
import type { PlayerViewProps } from "./playerViewTypes";
import { useEffect, useRef } from "react";

interface CheckpointStateOptions {
  episode: PlayerViewProps["episode"];
}

export function useCheckpointState({ episode }: CheckpointStateOptions) {
  // Resume-at-position bookkeeping. The resume point is keyed on the episode's
  // durable identity, so its Drive copy and the other device share it.
  const posKey = episodeKey(episode);
  // Whether this mount has applied a resume point to the element yet. Until
  // it has (and metadata is in), the element's position is not the
  // listener's — nothing may be saved from it.
  const restoredRef = useRef(false);
  const checkpointReadyRef = useRef(false);
  const restoredTargetRef = useRef<number | null>(null);
  // The cloud's answer: settled yet, and what it said (row / null = nothing
  // stored). Only a real answer settles it — "couldn't say" (offline, a 5xx,
  // a hung read) is asked again, never decided on: deciding then would make
  // this device's provisional row the winner over a newer position the cloud
  // merely failed to report.
  const cloudSettledRef = useRef(false);
  const cloudRef = useRef<StoredPosition | null | undefined>(undefined);
  // A cloud answer moves the playhead at most once per mount…
  const cloudAppliedRef = useRef(false);
  // …never after the listener SEEKED here (their choice beats any late
  // answer), and never once they've listened on more than a few seconds past
  // where the restore put them. A quick Play while a slow first read is still
  // in flight is not a choice of position — following the answer then is
  // exactly what they wanted. Set synchronously in `seekToMs`, so there is
  // no race with the async `play` event.
  const userSeekedRef = useRef(false);
  // Where the restore put the playhead, shifted by automatic (condensed)
  // skips so only real listening counts toward the late-answer window.
  const restoreAnchorRef = useRef(0);
  // User seeks so far, so a decision can tell whether one happened while its
  // read was pending.
  const seekCountRef = useRef(0);
  // A refresh read (back on a paused player) in flight: where playback was
  // when it started and the decided time an answer must beat. Saves stay
  // provisional until it decides, exactly as for the first read.
  const refreshRef = useRef<{
    anchorMs: number;
    baseUpdatedAtMs: number;
    seeks: number;
  } | null>(null);
  // Has the position changed since the last flush? Set while playing and on
  // seeks, CLEARED by every flush — otherwise each hide/pagehide/freeze would
  // re-save a paused position with a fresh clock and beat a newer one from
  // the other device.
  const dirtyRef = useRef(false);
  // The last position known to be the listener's (metadata in, resume
  // applied, no reload pending), for flushes that can't read the element —
  // React has already detached `audioRef` when effect cleanups run.
  // `atMs` is when it was observed: a flush long after (an errored player
  // hidden minutes later) is stamped with THAT, so it can't outrank a newer
  // position another device saved in between.
  const lastGoodRef = useRef<{
    posMs: number;
    durMs: number;
    atMs: number;
  } | null>(null);
  // Media position at the previous sample — `dirtyRef` is set only when the
  // position actually MOVED. A stalled-but-unpaused element (offline,
  // buffering, an iOS audio interruption) must not keep re-saving one frozen
  // spot with a fresh clock over the other device's progress.
  const lastSampleMsRef = useRef<number | null>(null);
  // Wall-clock of the last time the position actually MOVED (played on, or a
  // user seek). Every save is stamped with this, not "now": a player stalled
  // at 1:41 for ten minutes is still "at 1:41 as of ten minutes ago", and
  // must not outrank what another device did meanwhile.
  const movedAtRef = useRef(0);
  // The position (ms) of the last throttled save, so a frozen one isn't
  // re-saved every 5 s.
  const lastSavedPosRef = useRef<number | null>(null);
  // This device's local copy as it was when the episode OPENED — before any
  // write of this mount. A late cloud answer is weighed against this, not
  // against a quick Play's own 0:00 save seconds ago.
  const localAtOpenRef = useRef<StoredPosition | null>(null);
  // Wall-clock of the last throttled local save.
  const lastSaveRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return {
    posKey,
    restoredRef,
    checkpointReadyRef,
    restoredTargetRef,
    cloudSettledRef,
    cloudRef,
    cloudAppliedRef,
    userSeekedRef,
    restoreAnchorRef,
    seekCountRef,
    refreshRef,
    dirtyRef,
    lastGoodRef,
    lastSampleMsRef,
    movedAtRef,
    lastSavedPosRef,
    localAtOpenRef,
    lastSaveRef,
    mountedRef,
  };
}

interface PersistPlayerPositionOptions {
  preview: boolean;
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    | "lastSampleMsRef"
    | "restoreAnchorRef"
    | "dirtyRef"
    | "movedAtRef"
    | "lastGoodRef"
    | "posKey"
  >;
  position: Pick<
    ReturnType<typeof usePlayerPosition>,
    "positionIsListeners" | "checkpointAllowed" | "savePosition"
  >;
  seekState: Pick<ReturnType<typeof useSeekState>, "persistBeforeClose">;
  refreshFromCloud: () => void;
}

export function usePersistPlayerPosition({
  preview,
  element,
  checkpoints,
  position,
  seekState,
  refreshFromCloud,
}: PersistPlayerPositionOptions) {
  const { audioRef } = element;
  const {
    lastSampleMsRef,
    restoreAnchorRef,
    dirtyRef,
    movedAtRef,
    lastGoodRef,
    posKey,
  } = checkpoints;
  const { positionIsListeners, checkpointAllowed, savePosition } = position;
  const { persistBeforeClose } = seekState;

  // ── Resume-at-position persistence ─────────────────────────────────────
  // Save the current offset — locally, and flushed to the cloud — when the
  // page is hidden, frozen, or closed, or the player unmounts, so a reload
  // (or the other device) resumes here. React unmount cleanup does NOT run
  // when the browser kills the page — exactly the case to cover — hence the
  // page-lifecycle listeners. `freeze` is the last event Chrome on Android
  // fires before it discards a background tab to reclaim memory (SV-59); a
  // screen-off phone also keeps saving from the timeupdate-driven sample loop
  // while audio plays, so an abrupt kill loses at most one tick.
  useEffect(() => {
    if (preview) return;
    const persist = (keepalive: boolean, closing = false) => {
      const audio = audioRef.current;
      const previousMs = lastSampleMsRef.current ?? restoreAnchorRef.current;
      if (
        closing &&
        audio &&
        !audio.paused &&
        !audio.ended &&
        audio.currentTime * 1000 > previousMs &&
        positionIsListeners(audio)
      ) {
        dirtyRef.current = true;
        movedAtRef.current = Date.now();
      }
      if (!dirtyRef.current) return;
      // During unmount the ref is already null — fall back to the last
      // position known to be the listener's.
      const at =
        audio && !audio.ended && positionIsListeners(audio)
          ? {
              posMs: audio.currentTime * 1000,
              durMs: audio.duration * 1000,
              atMs: movedAtRef.current || Date.now(),
            }
          : lastGoodRef.current;
      if (!at || !checkpointAllowed()) return;
      if (
        savePosition(at.posMs, at.durMs, {
          flush: true,
          keepalive,
          observedAtMs: at.atMs,
        })
      ) {
        dirtyRef.current = false;
      }
    };
    persistBeforeClose.current = () => persist(false, true);
    const onLeave = () => persist(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") persist(true);
      else refreshFromCloud();
    };
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("freeze", onLeave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      persist(false);
      window.removeEventListener("pagehide", onLeave);
      document.removeEventListener("freeze", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs + stable
    // store
  }, [preview, posKey]);
}
