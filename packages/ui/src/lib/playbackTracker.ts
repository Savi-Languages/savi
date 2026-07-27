// Turns raw timeupdate ticks into at-most-one "heard" emission per line.
//
// Rules (savi player spec):
// - Entering a new line index fires heard for the PREVIOUS line iff at least
//   minPlayedFraction (default 50%) of its duration actually played.
// - "Actually played" is measured by accumulating tick-to-tick overlap with
//   the line's interval; deltas that are negative (backward seek) or larger
//   than maxTickDeltaMs (forward seek / stalled tab) are not counted.
// - A line fires EVERY time it is played through, not once per session. If you
//   heard the line twice, you heard its words twice, and Level 1 records what
//   happened rather than a tidied summary of it — massed repetition is
//   discounted in the scheduler (retrievability is ~1 right after the first
//   listen, so the stability gain collapses), which is the layer that can
//   actually weigh it. Deduplicating here would destroy the information
//   permanently instead.
// - Firing CONSUMES the accumulated credit, so each emission needs a fresh
//   minPlayedFraction. Without that, a line already played in full would
//   re-fire on any momentary scrub back into it, on leftover credit.
// - Scrub-spam is already impossible: seek deltas are never credited, so
//   skipping across a line accumulates nothing and fires nothing.
// - flush() evaluates the in-progress line — call it on 'ended' / unmount so
//   the last line of an episode is not lost.

import { lastLineStartingAtOrBefore } from "./sidecarSync";
import type { SidecarLine } from "./types";

export type HeardCallback = (lineIndex: number, atMs: number) => void;

export interface PlaybackTrackerOptions {
  /** Fraction of a line's duration that must play before it counts as heard. Default 0.5. */
  minPlayedFraction?: number;
  /**
   * Largest tick-to-tick delta (ms) still believed to be continuous playback.
   * Anything larger is treated as a seek and not credited. Default 2000
   * (background tabs can throttle timeupdate to ~1s).
   */
  maxTickDeltaMs?: number;
}

export class PlaybackTracker {
  private readonly minPlayedFraction: number;
  private readonly maxTickDeltaMs: number;

  private lastTickMs: number | null = null;
  private currentIndex = -1;
  private playedMs = new Map<number, number>();

  constructor(
    private readonly lines: SidecarLine[],
    private readonly onHeard: HeardCallback,
    options: PlaybackTrackerOptions = {},
  ) {
    this.minPlayedFraction = options.minPlayedFraction ?? 0.5;
    this.maxTickDeltaMs = options.maxTickDeltaMs ?? 2000;
  }

  tick(tMs: number): void {
    const prevTick = this.lastTickMs;
    const prevIndex = this.currentIndex;

    // 1. Credit the span since the previous tick to the line we were in.
    if (prevTick !== null && prevIndex >= 0) {
      const delta = tMs - prevTick;
      if (delta > 0 && delta <= this.maxTickDeltaMs) {
        const line = this.lines[prevIndex];
        const overlap = Math.min(tMs, line.endMs) - Math.max(prevTick, line.startMs);
        if (overlap > 0) {
          this.playedMs.set(prevIndex, (this.playedMs.get(prevIndex) ?? 0) + overlap);
        }
      }
    }

    // 2. Line-transition check (strict containment — lingering would delay
    //    the emission past the gap for no benefit).
    const index = this.containingLineIndex(tMs);
    if (index !== prevIndex) {
      this.maybeFire(prevIndex, tMs);
      this.currentIndex = index;
    }

    this.lastTickMs = tMs;
  }

  /** Evaluate the in-progress line; call on 'ended' or when leaving the player. */
  flush(): void {
    if (this.lastTickMs !== null) {
      this.maybeFire(this.currentIndex, this.lastTickMs);
    }
  }

  /** Forget everything (new episode / new listening session). */
  reset(): void {
    this.lastTickMs = null;
    this.currentIndex = -1;
    this.playedMs.clear();
  }

  private maybeFire(index: number, atMs: number): void {
    if (index < 0) return;
    const line = this.lines[index];
    const duration = Math.max(0, line.endMs - line.startMs);
    const played = this.playedMs.get(index) ?? 0;
    if (played >= duration * this.minPlayedFraction) {
      // Spend the credit: the next emission has to be earned by playing the
      // line again, not by re-entering it with the last pass's total still
      // banked.
      this.playedMs.set(index, 0);
      this.onHeard(index, atMs);
    }
  }

  private containingLineIndex(tMs: number): number {
    const i = lastLineStartingAtOrBefore(this.lines, tMs);
    if (i === -1) return -1;
    return tMs < this.lines[i].endMs ? i : -1;
  }
}
