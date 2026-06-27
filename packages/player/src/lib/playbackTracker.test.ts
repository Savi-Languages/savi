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

  it("a backward seek never re-fires an already-heard line, but replay credit accumulates for unheard ones", () => {
    tickAll([0, 500, 1000]); // L0 fully heard -> fires
    tracker.tick(1200); // 200ms of L1
    tracker.tick(100); // backward seek into L0 (L1 only 20% played: no fire)
    expect(heard.map((h) => h.lineIndex)).toEqual([0]);

    tickAll([600, 1100]); // replay L0 -> transition to L1 again: Set blocks a re-fire
    expect(heard.map((h) => h.lineIndex)).toEqual([0]);

    tickAll([1600, 2100]); // L1 accumulates 200 + 500 + 400 = 1100ms >= 500ms -> fires once
    expect(heard.map((h) => h.lineIndex)).toEqual([0, 1]);
  });

  it("seeking away from a line that already played >=50% still fires it once", () => {
    tickAll([1000, 1500, 2000]); // playback starts inside L1
    expect(heard.map((h) => h.lineIndex)).toEqual([1]);
    tracker.tick(0); // seek back; L1 already in the heard set
    tickAll([500, 1000, 1500, 2000]);
    expect(heard.map((h) => h.lineIndex)).toEqual([1, 0]);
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
