// Holding a button to speak, when opening a microphone takes time.
//
// `startRecording` is async — `getUserMedia` resolves a device, and even with
// permission already granted that is tens of milliseconds. A press and release
// shorter than that raced it, and the composer had nothing guarding the gap:
//
//   1. Press → `startRecording(…)` begins.
//   2. Release → the handler sees no recording yet and returns. Nothing stops.
//   3. The recorder opens into a void: microphone live, nobody holding it.
//
// From there it compounds. The orphan keeps the microphone open until the
// 60-second cap fires, which stops its tracks but leaves its chunks
// uncollected — so the NEXT release could resolve a recorder whose blob is
// empty, and an empty blob is the `400 "could not process file — is it a
// valid media file?"` that ended the session. The clips in between were the
// fragments that transcribed as one stray word.
//
// So the press and the release talk to each other through this, not through
// whatever the recorder happens to be doing:
//
//   - the intent (`held`) is recorded synchronously, on the press itself;
//   - a release that arrives before the microphone opens ABORTS it on arrival;
//   - a release is idempotent, because `mouseup` and `mouseleave` both fire;
//   - a clip too small to contain speech never leaves the device.

import type { Recording } from "./mic";

/**
 * Smallest clip worth sending.
 *
 * A container header with no audio in it is a few hundred bytes, and that is
 * exactly what a mis-fired recording produces. Whisper answers such a file
 * with a 400, which reaches the learner as "all speech providers failed" —
 * a frightening sentence for a button they pressed too briefly.
 */
export const MIN_CLIP_BYTES = 1200;

/**
 * What a release amounted to.
 *
 * Three outcomes, not two, and the third is why this is a union rather than
 * `Blob | null`. `mouseup` and `mouseleave` both call release, so the second
 * call of an ordinary successful press has nothing outstanding — and folding
 * that into the same `null` as "too short to hear" made every successful
 * recording end with "Didn't catch that". Idle is not a failure; it is the
 * absence of one.
 */
export type ReleaseResult =
  /** A clip worth sending. */
  | { kind: "clip"; blob: Blob }
  /** A press too brief to capture speech. Worth telling the learner. */
  | { kind: "too_short" }
  /** Nothing was outstanding. Say nothing. */
  | { kind: "idle" };

export interface PushToTalk {
  /** The button went down. Safe to call twice; the second is ignored. */
  press(start: () => Promise<Recording>): void;
  /** The button came up (or the pointer left it). */
  release(): Promise<ReleaseResult>;
  /** Whether a press is outstanding — what the button renders from. */
  held(): boolean;
  /** The press ended WITHOUT a release: a cancelled touch, the window losing
   *  focus, the view going away. Whatever was captured is discarded, never
   *  sent — the exemption this feature has from hard constraint #1 covers
   *  audio recorded only while the control is held, and after a cancelled
   *  touch it is not. */
  cancel(): void;
}

export function createPushToTalk(): PushToTalk {
  let held = false;
  let opening: Promise<Recording | null> | null = null;
  /** A failed open, kept until the release that can report it.
   *
   *  Held rather than rethrown from the press, because the press is a
   *  synchronous event handler with nowhere to catch an async failure — and a
   *  promise rejecting with nobody attached is an unhandled rejection, which
   *  is a warning in the console and nothing at all in the UI. */
  let failure: unknown = null;

  return {
    held: () => held,

    press(start) {
      if (held) return;
      held = true;
      failure = null;
      const pending: Promise<Recording | null> = start().then(
        (rec) => {
          // A newer press may already be held when the old device opens.
          if (opening !== pending) {
            rec.abort();
            return null;
          }
          return rec;
        },
        (e) => {
          if (opening !== pending) return null;
          held = false;
          failure = e;
          return null;
        },
      );
      opening = pending;
    },

    cancel() {
      if (!held) return;
      held = false;
      const pending = opening;
      opening = null;
      // Opening or open, the microphone is released and the clip dropped. A
      // recording still opening is aborted on arrival by `press`, since
      // it no longer owns the open request.
      void pending?.then((rec) => rec?.abort());
    },

    async release(): Promise<ReleaseResult> {
      // Checked before `held`, which the failure itself cleared.
      if (failure !== null) {
        const e = failure;
        failure = null;
        opening = null;
        throw e;
      }
      if (!held) return { kind: "idle" };
      held = false;
      const pending = opening;
      opening = null;
      if (!pending) return { kind: "idle" };

      const rec = await pending;
      // Aborted because the release beat the device open: the press was too
      // brief to have captured anything, which is worth saying.
      if (!rec) return { kind: "too_short" };
      const blob = await rec.stop();
      return blob.size >= MIN_CLIP_BYTES
        ? { kind: "clip", blob }
        : { kind: "too_short" };
    },
  };
}
