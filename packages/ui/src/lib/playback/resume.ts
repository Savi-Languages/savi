/**
 * Below this, a position isn't worth remembering — you'd barely have started.
 */
export const MIN_RESUME_MS = 3000;

/** Within this of the end, treat the episode as finished and start fresh
 *  rather than resuming two seconds before the credits. */
export const END_GUARD_MS = 3000;
const CHECKPOINT_INTERVAL_MS = 5000;

/** The total shown to the user must honor every trustworthy duration signal.
 * Catalog metadata can lag a rebuilt capture, while the transcript and live
 * playback clock can already prove that the recording extends farther. */
export function playbackDisplayDurationMs(...candidates: number[]): number {
  return candidates.reduce(
    (maximum, candidate) =>
      Number.isFinite(candidate) && candidate > maximum ? candidate : maximum,
    0,
  );
}

/**
 * Whether a periodic checkpoint should be written now. Positions below the
 * resume threshold deliberately do not consume the throttle window: on fast
 * playback Android can otherwise reach several media seconds before the next
 * eligible save, then lose that progress if the process is stopped.
 */
export function playbackCheckpointDue(
  positionMs: number,
  nowMs: number,
  lastSavedAtMs: number,
): boolean {
  return (
    Number.isFinite(positionMs) &&
    positionMs >= MIN_RESUME_MS &&
    Number.isFinite(nowMs) &&
    nowMs - lastSavedAtMs > CHECKPOINT_INTERVAL_MS
  );
}

/** A retained native service can report an older position before React reads
 * and applies the local resume point. Do not let that state arm a write which
 * can replace the newer saved checkpoint. */
export function nativeCheckpointMayStart(
  restoreEvaluated: boolean,
  nativeAdvancedAway: boolean,
  restoredTargetMs: number | null,
  readyState: number,
): boolean {
  return (
    restoreEvaluated &&
    !nativeAdvancedAway &&
    restoredTargetMs === null &&
    readyState >= 1
  );
}

/**
 * Where playback should start given a saved position and the episode's known
 * duration. Returns 0 (start fresh) when there's nothing worth resuming, or
 * the saved spot is within {@link END_GUARD_MS} of the end, or it lands past
 * the end entirely — the latter happens when a takes-dashboard rebuild
 * shortened the condensed episode under a stale saved position. Pure.
 */
export function resumePositionMs(
  savedMs: number | null,
  durationMs: number,
): number {
  if (
    savedMs === null ||
    !Number.isFinite(savedMs) ||
    savedMs < MIN_RESUME_MS
  ) {
    return 0;
  }
  if (
    Number.isFinite(durationMs) &&
    durationMs > 0 &&
    savedMs >= durationMs - END_GUARD_MS
  ) {
    return 0;
  }
  return savedMs;
}

/** Prefer Android's durable native checkpoint when one exists. A native zero
 * is meaningful: it is a restart/completion tombstone and must not revive an
 * older WebView checkpoint. */
export function resolveResumePositionMs(
  nativeMs: number | null,
  webMs: number | null,
  durationMs: number,
): number {
  return resumePositionMs(nativeMs === null ? webMs : nativeMs, durationMs);
}
