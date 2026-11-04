// Waiting for the scene to finish speaking before the debrief replaces it.
//
// The scene's last line is still being voiced when the orchestrator calls the
// goal, so showing the debrief the instant the turn resolves cuts the closing
// line off mid-sentence — and that line is usually the one that says whether
// it worked.
//
// Waiting on Web Speech is not the same as waiting on a promise you own.
// Voices are missing, engines swallow `end` after a `cancel`, webviews differ.
// So the wait is bounded: the debrief is what the learner is owed, and it must
// arrive whether or not the platform ever admits the utterance is over.

/** Longest the debrief will wait on a closing line.
 *
 *  Generous rather than tight — 50 words at a slow rate is well under this,
 *  and the only thing a too-long bound costs is a stuck debrief in the rare
 *  case where the platform never reports the end. A too-short one would clip
 *  every normal scene's last line, which is the bug this exists to fix. */
export const SPEECH_GRACE_MS = 20_000;

/**
 * Resolve when `promise` settles, or after `ms`, whichever comes first.
 *
 * Never rejects: the caller is waiting for permission to move on, and a
 * failure to speak is still permission.
 */
export function settledWithin(
  promise: Promise<unknown>,
  ms: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    void promise.then(finish, finish);
  });
}
