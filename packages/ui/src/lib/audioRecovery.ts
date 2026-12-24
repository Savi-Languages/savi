// When the re-listen player may quietly reload a failed <audio> element.
//
// A media element that errors stays errored: `play()` then rejects with
// NotSupportedError ("The element has no supported sources") forever, and the
// only way out used to be leaving the episode and coming back. Most of these
// failures are transient — a service worker that was killed and lost the Drive
// token (see swDriveToken.ts), a token that expired during a long pause — and a
// re-primed `load()` fixes them. But a genuinely broken file fails the same way
// every time, so the automatic retry is rate-limited to avoid a reload loop.

/** MediaError.MEDIA_ERR_ABORTED — the load was cancelled (e.g. src changed),
 *  which is not a failure to recover from. */
const MEDIA_ERR_ABORTED = 1;

/**
 * One automatic attempt per this window. A second failure inside it is shown.
 */
export const AUTO_RECOVER_WINDOW_MS = 15_000;

/**
 * Should a media error trigger an automatic reload?
 *
 * @param lastAttemptAt when the previous automatic attempt ran (`null` = never)
 * @param errorCode     `audio.error?.code`
 */
export function shouldAutoRecover(
  lastAttemptAt: number | null,
  now: number,
  errorCode: number | undefined,
): boolean {
  if (errorCode === MEDIA_ERR_ABORTED) return false;
  return (
    lastAttemptAt === null || now - lastAttemptAt >= AUTO_RECOVER_WINDOW_MS
  );
}

/** The position to resume a reloaded element at: where it was, else where the
 *  UI last showed it (an element that failed before metadata reports 0). */
export function recoveryPositionMs(
  elementMs: number,
  shownMs: number,
): number | null {
  const at = elementMs > 0 ? elementMs : shownMs;
  return Number.isFinite(at) && at > 0 ? at : null;
}
