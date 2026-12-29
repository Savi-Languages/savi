// React binding for the engagement clock (SV-21).
//
// Owns the three things a page shouldn't have to think about: sampling on a
// cadence that survives a hidden tab, stamping each flushed block with an id /
// language / source, and queueing it for the cloud.
//
// SV-20's reviewer is the second consumer — it passes
// `{ kind: "flashcard", backgroundKind: null, playing: () => false }` and the
// interaction-recency rule does the rest, since "recently answered a card" IS
// the definition of reviewing.

import type { ActivityKind } from "@savi/shared";
import { useEffect, useRef } from "react";
import { EngagementClock } from "@savi/shared/engagement-clock";
import { drainSoon, queue } from "./instances";
import type { EngagementSessionPayload } from "./types";

/** Poll cadence. Deliberately `setInterval` rather than rAF: rAF is paused
 *  entirely in a hidden tab, and hidden-tab audio is exactly the case
 *  `relisten`/`listen` exist to measure. */
const TICK_MS = 1_000;

export interface UseEngagementClockOptions {
  /** Kind while the surface is attended. */
  kind: ActivityKind;
  /** Kind while playing but hidden/unfocused; `null` to stop counting. */
  backgroundKind?: ActivityKind | null;
  /** Target language. An empty string disarms the clock. */
  lang: string;
  /** Provenance, e.g. `relisten:<episodeId>`. */
  source?: string;
  /** Whether media is advancing. Omit for surfaces with no media (a reviewer),
   *  which then count purely on interaction recency. */
  playing?: () => boolean;
  /** Whether the media has ever played, and whether it has finished. Omit for
   *  a surface with no media: presence alone is the activity there. Supplying
   *  them stops paused-but-present time counting before the first play or
   *  after the end — sitting on a loaded-but-unstarted episode is not
   *  listening to it. */
  everPlayed?: () => boolean;
  ended?: () => boolean;
  /** Media position (ms) and playback rate. Supplying them lets a long
   *  sampling gap — a phone with its screen off stretches timers and
   *  `timeupdate` far apart while the audio keeps playing (SV-59) — be
   *  credited by how far the media actually advanced instead of discarded. */
  mediaTimeMs?: () => number | undefined;
  /** Not paused and not ended — playing or MEANT to be, through a buffering
   *  stall. Keeps the long-gap anchor alive across a stall. Default: `playing`.
   */
  mediaActive?: () => boolean;
  playbackRate?: () => number;
  /** Master switch — a paused/idle surface still needs the clock mounted so it
   *  can flush, so this gates accrual rather than the hook itself. */
  enabled?: boolean;
  /** Called once per flush to DRAIN the speech played since the last flush
   *  (SV-30 measured WPM). Return `undefined` when nothing accrued — the
   *  session then carries no speech fields rather than zeros. */
  speechStats?: () =>
    { speakingMs: number; spokenTokenCount: number } | undefined;
  /** The session's gloss environment, stamped onto every flushed block. */
  glossMode?: "bare" | "glossed";
}

/**
 * Run an engagement clock for as long as this component is mounted.
 *
 * Returns a `sample()` you can call from a media event (`timeupdate`) in
 * addition to the interval — iOS Safari can freeze timers in a backgrounded
 * tab even while audio plays, and the media pipeline keeps firing when the
 * timer does not. Extra ticks are harmless: credit comes from the delta
 * between ticks, not their number.
 */
export function useEngagementClock(options: UseEngagementClockOptions): {
  sample: () => void;
} {
  const optsRef = useRef(options);
  optsRef.current = options;
  const sampleRef = useRef<() => void>(() => {});
  const owner = queue.currentOwner();
  const scope = queue.currentScope();

  useEffect(() => {
    let lastInteractionAt = performance.now();
    const noteInteraction = (): void => {
      lastInteractionAt = performance.now();
    };

    const clock = new EngagementClock({
      foregroundKind: optsRef.current.kind,
      backgroundKind:
        optsRef.current.backgroundKind === undefined
          ? null
          : optsRef.current.backgroundKind,
      onFlush: (session) => {
        const { lang, source } = optsRef.current;
        // Drained BEFORE the lang gate — speech that played under an unset
        // language must be discarded with its block, not leak into the next.
        const speech = optsRef.current.speechStats?.();
        if (!lang) return;
        const payload: EngagementSessionPayload = {
          id: crypto.randomUUID(),
          kind: session.kind,
          lang,
          source,
          engagedMs: session.engagedMs,
          startedAtMs: session.startedAtMs,
          endedAtMs: session.endedAtMs,
          // Recorded now because it can never be recovered: without it,
          // relocating would retroactively re-bucket this day.
          tzOffsetMin: -new Date().getTimezoneOffset(),
          ...(speech ?? {}),
          glossMode: optsRef.current.glossMode,
          createdAtMs: Date.now(),
        };
        // Through the queue, so a flush while offline survives to the next
        // drain instead of being dropped on a failed fetch.
        // The next online event may never fire on an already connected host.
        void queue
          .enqueue("session", payload, { owner, scope })
          .then(drainSoon, () => {
            // A sign-out can disarm the queue before the player unmounts.
            console.warn("Could not queue the last activity session.");
          });
      },
    });

    const sample = (): void => {
      const o = optsRef.current;
      if (!o.lang) return;
      if (o.enabled === false) {
        clock.tick(performance.now(), Date.now(), {
          playing: false,
          visible: false,
          focused: false,
          lastInteractionAt,
        });
        return;
      }
      clock.tick(performance.now(), Date.now(), {
        playing: o.playing?.() ?? false,
        visible: document.visibilityState === "visible",
        focused: document.hasFocus(),
        lastInteractionAt,
        everPlayed: o.everPlayed?.(),
        ended: o.ended?.(),
        mediaTimeMs: o.mediaTimeMs?.(),
        mediaActive: o.mediaActive?.(),
        playbackRate: o.playbackRate?.(),
      });
    };
    sampleRef.current = sample;

    const timer = window.setInterval(sample, TICK_MS);
    const opts = { capture: true, passive: true } as const;
    document.addEventListener("keydown", noteInteraction, opts);
    document.addEventListener("pointerdown", noteInteraction, opts);
    document.addEventListener("wheel", noteInteraction, opts);

    // Best effort: a closing tab may not run cleanup, and `pagehide` is the
    // most reliable of a bad set. The clock's 5-minute chunking is what
    // actually bounds the loss.
    const onPageHide = (): void => {
      // Include playback since the last timer tick before applying the
      // minimum session length. A hidden WebView may skip several ticks.
      sample();
      clock.flush();
    };
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("keydown", noteInteraction, opts);
      document.removeEventListener("pointerdown", noteInteraction, opts);
      document.removeEventListener("wheel", noteInteraction, opts);
      window.removeEventListener("pagehide", onPageHide);
      sampleRef.current = () => {};
      clock.flush();
    };
    // Re-created only when the identity of what's being measured changes;
    // everything else is read through optsRef so a re-render can't restart the
    // clock and lose the open block.
  }, [options.kind, options.backgroundKind, owner, scope]);

  return { sample: () => sampleRef.current() };
}
