import { beforeEach, describe, expect, it } from "vitest";
import { PlaybackTracker } from "./playbackTracker";
import type { SidecarLine } from "./types";

function line(index: number, startMs: number, endMs: number): SidecarLine {
  return { index, text: `line ${index}`, startMs, endMs, sourceStartMs: startMs };
}

// L0 [0,1000) L1 [1000,2000) L2 [2000,4000)
const LINES: SidecarLine[] = [line(0, 0, 1000), line(1, 1000, 2000), line(2, 2000, 4000)];

let heard: Array<{ lineIndex: number; atMs: number }>;
let tracker: PlaybackTracker;

beforeEach(() => {
  heard = [];
  tracker = new PlaybackTracker(LINES, (lineIndex, atMs) => heard.push({ lineIndex, atMs }));
});

function tickAll(times: number[]) {
  for (const t of times) tracker.tick(t);
}

describe("sequential playback", () => {
  it("fires heard once per line transition when the line played fully", () => {
    tickAll([0, 250, 500, 750, 1000]); // crossing into L1 at t=1000
    expect(heard).toEqual([{ lineIndex: 0, atMs: 1000 }]);
    tickAll([1250, 1500, 1750, 2000]); // crossing into L2
    expect(heard.map((h) => h.lineIndex)).toEqual([0, 1]);
  });

  it("fires at exactly the 50% played boundary (>=)", () => {
    tickAll([500, 750, 1000]); // joined L0 midway: 500ms of a 1000ms line
    expect(heard.map((h) => h.lineIndex)).toEqual([0]);
  });

  it("does not fire when less than 50% of the line played", () => {
    tickAll([600, 850, 1000, 1250]); // only 400ms of L0 heard before the transition
    expect(heard).toEqual([]);
  });

  it("fires the final line when playback runs past its end", () => {
    tickAll([2000, 2500, 3000, 3500, 4000]); // 4000 is past L2's end -> index -1
    expect(heard.map((h) => h.lineIndex)).toEqual([2]);
  });

  it("handles repeated identical ticks without crashing or double-firing", () => {
    tickAll([0, 0, 500, 500, 1000, 1000]);
    expect(heard.map((h) => h.lineIndex)).toEqual([0]);
  });
});

describe("seeks", () => {
  it("a forward seek does not count the skipped span as listening", () => {
    tickAll([0, 250]); // 250ms of L0
    tracker.tick(2800); // jump (delta > maxTickDeltaMs) into L2
    tickAll([3100, 3400]); // 600ms of L2 (< 50% of 2000ms)
    expect(heard).toEqual([]);
  });

  it("re-fires a line that is genuinely replayed", () => {
    // Hearing a line twice IS hearing its words twice. Level 1 records that;
    // the scheduler discounts the repetition (see review.rs). Deduplicating
    // here would throw the second listen away permanently.
    tickAll([0, 500, 1000]); // L0 fully heard -> fires
    tracker.tick(1200); // 200ms of L1
    tracker.tick(100); // backward seek into L0 (seek delta uncredited)
    expect(heard.map((h) => h.lineIndex)).toEqual([0]);

    tickAll([600, 1100]); // replay L0 in full -> fires AGAIN on leaving it
    expect(heard.map((h) => h.lineIndex)).toEqual([0, 0]);

    tickAll([1600, 2100]); // L1 reaches its own threshold
    expect(heard.map((h) => h.lineIndex)).toEqual([0, 0, 1]);
  });

  it("spends the credit on firing, so a scrub back does not re-fire for free", () => {
    // The failure this guards: L1 has already banked 100% of its duration, so
    // without consuming that credit, dipping into it for 1ms would emit again.
    tickAll([1000, 1500, 2000]); // L1 played in full -> fires
    expect(heard.map((h) => h.lineIndex)).toEqual([1]);

    tracker.tick(1400); // seek back into L1 (backward delta, uncredited)
    tracker.tick(1450); // 50ms of real playback — nowhere near the 500ms bar
    tracker.tick(5000); // leave via a big forward seek (delta > 2000, uncredited)
    expect(heard.map((h) => h.lineIndex)).toEqual([1]);
  });

  it("skipping across a line never fires it", () => {
    // Seek deltas are never credited, so scrubbing through the episode
    // accumulates nothing — which is why dropping the dedup is safe.
    tracker.tick(0);
    tracker.tick(3000); // skip across L0 and L1 (delta > 2000 -> uncredited)
    tracker.tick(3001); // 1ms inside L2
    tracker.tick(9000); // skip out again
    expect(heard.map((h) => h.lineIndex)).toEqual([]);
  });
});

describe("flush", () => {
  it("fires a qualified in-progress line (episode ended mid-line) exactly once", () => {
    tickAll([2000, 2500, 3000, 3900]); // 1900ms of L2 (>= 1000ms), still inside it
    expect(heard).toEqual([]);
    tracker.flush();
    expect(heard.map((h) => h.lineIndex)).toEqual([2]);
    tracker.flush();
    expect(heard.map((h) => h.lineIndex)).toEqual([2]);
  });

  it("does not fire an unqualified line", () => {
    tickAll([2000, 2400]);
    tracker.flush();
    expect(heard).toEqual([]);
  });
});

describe("reset", () => {
  it("clears heard state and played accumulation for a new session", () => {
    tickAll([0, 500, 1000]);
    expect(heard.map((h) => h.lineIndex)).toEqual([0]);
    tracker.reset();
    tickAll([0, 500, 1000]);
    expect(heard.map((h) => h.lineIndex)).toEqual([0, 0]);
  });
});

describe("options", () => {
  it("respects a custom minPlayedFraction", () => {
    const strict: Array<number> = [];
    const t = new PlaybackTracker(LINES, (i) => strict.push(i), { minPlayedFraction: 0.9 });
    t.tick(200);
    t.tick(700); // 500ms of L0 = 50% < 90%
    t.tick(1200);
    expect(strict).toEqual([]);
  });

  it("respects a custom maxTickDeltaMs for seek detection", () => {
    const fired: Array<number> = [];
    const t = new PlaybackTracker(LINES, (i) => fired.push(i), { maxTickDeltaMs: 100 });
    t.tick(0);
    t.tick(600); // delta 600 > 100 -> treated as a seek, nothing accumulates
    t.tick(1100); // delta 500 > 100 -> same; transition out of L0 without credit
    expect(fired).toEqual([]);
  });
});
