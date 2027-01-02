export const sentenceEndPaddingMs = 200;

// Seek in source milliseconds, independent of the playback rate. Cue times
// remain the stable identifiers for saved words, captions and progress.
export function sentenceStart(startMs: number) {
  return Math.max(0, startMs - 350);
}

/** Use for bounded sentence playback only. Never expand an empty cue. */
export function sentenceWindow(
  startMs: number,
  endMs: number,
  durationMs?: number,
) {
  const limit =
    durationMs && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : Infinity;
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs < 0 ||
    startMs >= limit ||
    endMs <= startMs
  )
    return { startMs, endMs };
  return {
    startMs: sentenceStart(startMs),
    endMs: Math.min(endMs + sentenceEndPaddingMs, limit),
  };
}
