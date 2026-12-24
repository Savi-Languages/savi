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
// - Screen-off gaps (SV-59): a phone with the screen off spaces timeupdate tens
//   of seconds apart while the audio plays on. A delta over maxTickDeltaMs is
//   still credited when the caller passes the WALL clock and it covers the
//   media advance (÷ playbackRate) — a seek is instant, real playback is not.
//   Every line the gap crossed is credited and fired, not just the one it
//   started in. The caller re-anchors with a tick right before and right
//   after each seek, so a seek followed by a stall can't pass as playback.
// - flush() evaluates the in-progress line — call it on 'ended' / unmount so
//   the last line of an episode is not lost.

import { lastLineStartingAtOrBefore } from "./sidecarSync";
import type { SidecarLine } from "./types";

export type HeardCallback = (lineIndex: number, atMs: number) => void;

export interface PlaybackTrackerOptions {
  /**
   * Fraction of a line's duration that must play before it counts as heard.
   * Default 0.5.
   */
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
  private lastWallMs: number | null = null;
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

  /**
   * @param tMs   media position
   * @param clock the wall clock and playback rate at this tick. Optional:
   *              without it, gaps over `maxTickDeltaMs` are never credited
   *              (the pre-SV-59 behaviour).
   */
  tick(tMs: number, clock?: { wallMs: number; rate?: number }): void {
    const prevTick = this.lastTickMs;
    const prevWall = this.lastWallMs;
    const prevIndex = this.currentIndex;
    const index = this.containingLineIndex(tMs);
    let firedPrev = false;

    // 1. Credit the span since the previous tick to the line we were in.
    if (prevTick !== null) {
      const delta = tMs - prevTick;
      if (delta > 0 && delta <= this.maxTickDeltaMs) {
        if (prevIndex >= 0) this.credit(prevIndex, prevTick, tMs);
      } else if (
        delta > 0 &&
        clock &&
        prevWall !== null &&
        this.wallCovers(delta, clock.wallMs - prevWall, clock.rate)
      ) {
        // A long but REAL stretch of playback (screen off): credit every line
        // it crossed, and fire the ones it played through — the transition
        // below only ever looks at the line the gap started in.
        // Fire in listening order: the line the gap started in first.
        if (prevIndex >= 0) this.credit(prevIndex, prevTick, tMs);
        if (prevIndex >= 0 && index !== prevIndex) {
          this.maybeFire(prevIndex, Math.min(this.lines[prevIndex].endMs, tMs));
          firedPrev = true;
        }
        for (let i = 0; i < this.lines.length; i++) {
          const line = this.lines[i];
          if (i === prevIndex || line.endMs <= prevTick || line.startMs >= tMs)
            continue;
          this.credit(i, prevTick, tMs);
          if (i !== index) this.maybeFire(i, Math.min(line.endMs, tMs));
        }
      }
    }

    // 2. Line-transition check (strict containment — lingering would delay
    //    the emission past the gap for no benefit).
    if (index !== prevIndex) {
      if (!firedPrev) this.maybeFire(prevIndex, tMs);
      this.currentIndex = index;
    }

    this.lastTickMs = tMs;
    this.lastWallMs = clock ? clock.wallMs : null;
  }

  /** Did enough wall time pass to have PLAYED `mediaDeltaMs` at `rate`? A
   *  small allowance absorbs timer jitter; a seek has (almost) none. */
  private wallCovers(
    mediaDeltaMs: number,
    wallDeltaMs: number,
    rate = 1,
  ): boolean {
    const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
    return wallDeltaMs > 0 && mediaDeltaMs <= wallDeltaMs * r * 1.1 + 250;
  }

  private credit(index: number, fromMs: number, toMs: number): void {
    const line = this.lines[index];
    const overlap = Math.min(toMs, line.endMs) - Math.max(fromMs, line.startMs);
    if (overlap > 0)
      this.playedMs.set(index, (this.playedMs.get(index) ?? 0) + overlap);
  }

  /**
   * Evaluate the in-progress line; call on 'ended' or when leaving the player.
   */
  flush(): void {
    if (this.lastTickMs !== null) {
      this.maybeFire(this.currentIndex, this.lastTickMs);
    }
  }

  /** Forget everything (new episode / new listening session). */
  reset(): void {
    this.lastTickMs = null;
    this.lastWallMs = null;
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
