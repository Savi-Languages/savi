import { beforeEach, describe, expect, it } from "vitest";
import { PlaybackTracker } from "./playbackTracker";
import type { SidecarLine } from "./types";

function line(index: number, startMs: number, endMs: number): SidecarLine {
  return {
    index,
    text: `line ${index}`,
    startMs,
    endMs,
    sourceStartMs: startMs,
  };
}

// L0 [0,1000) L1 [1000,2000) L2 [2000,4000)
const LINES: SidecarLine[] = [
  line(0, 0, 1000),
  line(1, 1000, 2000),
  line(2, 2000, 4000),
];

let heard: Array<{ lineIndex: number; atMs: number }>;
let tracker: PlaybackTracker;

beforeEach(() => {
  heard = [];
  tracker = new PlaybackTracker(LINES, (lineIndex, atMs) =>
    heard.push({ lineIndex, atMs }),
  );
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
    // only 400ms of L0 heard before the transition
    tickAll([600, 850, 1000, 1250]);
    expect(heard).toEqual([]);
  });

  it("fires the final line when playback runs past its end", () => {
    // 4000 is past L2's end -> index -1
    tickAll([2000, 2500, 3000, 3500, 4000]);
    expect(heard.map((h) => h.lineIndex)).toEqual([2]);
  });

  it(
    "handles repeated identical ticks " + "without crashing or double-firing",
    () => {
      tickAll([0, 0, 500, 500, 1000, 1000]);
      expect(heard.map((h) => h.lineIndex)).toEqual([0]);
    },
  );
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

  it(
    "spends the credit on firing, " +
      "so a scrub back does not re-fire for free",
    () => {
      // The failure this guards: L1 has already banked 100% of its duration, so
      // without consuming that credit, dipping into it for 1ms would emit
      // again.
      tickAll([1000, 1500, 2000]); // L1 played in full -> fires
      expect(heard.map((h) => h.lineIndex)).toEqual([1]);

      tracker.tick(1400); // seek back into L1 (backward delta, uncredited)
      tracker.tick(1450); // 50ms of real playback — nowhere near the 500ms bar
      // leave via a big forward seek (delta > 2000, uncredited)
      tracker.tick(5000);
      expect(heard.map((h) => h.lineIndex)).toEqual([1]);
    },
  );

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
  it(
    "fires a qualified in-progress line (episode ended mid-line) exactly " +
      "once",
    () => {
      // 1900ms of L2 (>= 1000ms), still inside it
      tickAll([2000, 2500, 3000, 3900]);
      expect(heard).toEqual([]);
      tracker.flush();
      expect(heard.map((h) => h.lineIndex)).toEqual([2]);
      tracker.flush();
      expect(heard.map((h) => h.lineIndex)).toEqual([2]);
    },
  );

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
    const t = new PlaybackTracker(LINES, (i) => strict.push(i), {
      minPlayedFraction: 0.9,
    });
    t.tick(200);
    t.tick(700); // 500ms of L0 = 50% < 90%
    t.tick(1200);
    expect(strict).toEqual([]);
  });

  it("respects a custom maxTickDeltaMs for seek detection", () => {
    const fired: Array<number> = [];
    const t = new PlaybackTracker(LINES, (i) => fired.push(i), {
      maxTickDeltaMs: 100,
    });
    t.tick(0);
    t.tick(600); // delta 600 > 100 -> treated as a seek, nothing accumulates
    // delta 500 > 100 -> same; transition out of L0 without credit
    t.tick(1100);
    expect(fired).toEqual([]);
  });
});

describe("screen-off gaps (SV-59)", () => {
  // A phone with the screen off: timeupdate arrives tens of seconds apart
  // while the audio plays on. Wall clock passed alongside media time.
  const LONG: SidecarLine[] = [
    line(0, 0, 4000),
    line(1, 10_000, 14_000),
    line(2, 20_000, 24_000),
    line(3, 30_000, 34_000),
  ];

  function longTracker() {
    const out: Array<{ lineIndex: number; atMs: number }> = [];
    const t = new PlaybackTracker(LONG, (lineIndex, atMs) =>
      out.push({ lineIndex, atMs }),
    );
    return { t, out };
  }

  it(
    "credits and fires every line a long, " +
      "real stretch of playback crossed",
    () => {
      const { t, out } = longTracker();
      t.tick(0, { wallMs: 1_000_000 });
      // 31 s of media in 31 s of wall time — no ticks in between.
      t.tick(31_000, { wallMs: 1_031_000 });
      expect(out.map((h) => h.lineIndex)).toEqual([0, 1, 2]);
      t.tick(34_000, { wallMs: 1_034_000 });
      t.tick(35_000, { wallMs: 1_035_000 });
      expect(out.map((h) => h.lineIndex)).toEqual([0, 1, 2, 3]);
    },
  );

  it("scales by playback rate", () => {
    const { t, out } = longTracker();
    t.tick(0, { wallMs: 0 });
    // 1.5× speed: 31 s of media in ~20.7 s of wall time is still real playback.
    t.tick(31_000, { wallMs: 20_700, rate: 1.5 });
    expect(out.map((h) => h.lineIndex)).toEqual([0, 1, 2]);
  });

  it("still treats a seek as a seek: big media jump, little wall time", () => {
    const { t, out } = longTracker();
    t.tick(0, { wallMs: 0 });
    t.tick(500, { wallMs: 500 });
    t.tick(31_000, { wallMs: 600 }); // jumped 30 s in 100 ms
    expect(out).toEqual([]);
  });

  it("does not credit a long gap when the caller gives no wall clock", () => {
    const { t, out } = longTracker();
    t.tick(0);
    t.tick(31_000);
    expect(out).toEqual([]);
  });

  it(
    "re-anchoring around a seek stops a " +
      "seek-then-stall from counting as listening",
    () => {
      const { t, out } = longTracker();
      t.tick(1000, { wallMs: 0 });
      // The player ticks at the old spot just before the seek and at the new
      // spot right after it, so the stall that follows measures from 31 s.
      t.tick(1000, { wallMs: 10 });
      t.tick(31_000, { wallMs: 11 });
      // a 9-minute stall at the new spot
      t.tick(31_000, { wallMs: 9 * 60_000 });
      expect(out).toEqual([]);
    },
  );
});

it("credits short utterances between ticks without counting a seek", () => {
  const lines = [line(0, 100, 400), line(1, 600, 900), line(2, 1050, 1250)];
  const heard: number[] = [];
  const tracker = new PlaybackTracker(lines, (i) => heard.push(i));
  tracker.tick(0);
  tracker.tick(500);
  expect(heard).toEqual([0]);
  tracker.seek(1000, 300);
  tracker.tick(1300);
  expect(heard).toEqual([0, 2]);
  tracker.seek(600, 400);
  tracker.tick(920);
  expect(heard).toEqual([0, 2, 1]);
});
