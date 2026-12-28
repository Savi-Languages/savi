import { describe, expect, it } from "vitest";
import {
  chunkBudget,
  planEviction,
  planFetch,
  streamDuration,
  type StreamLayout,
} from "./streamSchedule";
import { parseMfra } from "./mp4Index";
import {
  REAL_MFRA,
  REAL_MFRA_OFFSET,
  REAL_TIMESCALE,
} from "./__fixtures__/realFragmentedMp4";

/** 10 fragments of exactly 2 s and 16 000 bytes, media from byte 1000. */
const layout: StreamLayout = {
  starts: Array.from({ length: 10 }, (_, i) => i * 2),
  offsets: Array.from({ length: 10 }, (_, i) => 1000 + i * 16_000),
  mediaEnd: 1000 + 10 * 16_000,
  duration: 20,
};
const opts = { lookaheadSec: 8, chunkBytes: 48_000, startBytes: 16_000 };

describe(
  "planFetch — what to fetch next, " + "from what is actually buffered",
  () => {
    it(
      "nothing buffered: just the fragment under the playhead, " +
        "so playback starts at once",
      () => {
        expect(planFetch(layout, [], 0, opts)).toEqual({
          first: 0,
          end: 1,
          start: 1000,
          endByte: 16_999,
        });
      },
    );

    it(
      "after a seek into unbuffered audio: the fragment containing the " +
        "target, " +
        "nothing before it",
      () => {
        expect(planFetch(layout, [[0, 4]], 13, opts)).toEqual({
          first: 6,
          end: 7,
          start: 97_000,
          endByte: 112_999,
        });
      },
    );

    it(
      "playing inside a buffered range: continue from its end, " + "in chunks",
      () => {
        expect(planFetch(layout, [[0, 4]], 1, opts)).toEqual({
          first: 2,
          end: 5,
          start: 33_000,
          endByte: 80_999,
        });
      },
    );

    it("stops once the lookahead is covered", () => {
      expect(planFetch(layout, [[0, 10]], 1, opts)).toBeNull();
    });

    it("never re-fetches a range that is already buffered further on", () => {
      // Seeked back to 2 s with 8–14 s still buffered: fill 4–8 only.
      const p = planFetch(
        layout,
        [
          [2, 4],
          [8, 14],
        ],
        2.5,
        { ...opts, lookaheadSec: 30 },
      );
      expect(p).toEqual({ first: 2, end: 4, start: 33_000, endByte: 64_999 });
    });

    it(
      "jumps the gap between buffered " + "ranges once the first is exhausted",
      () => {
        expect(
          planFetch(
            layout,
            [
              [0, 4],
              [4.01, 6],
            ],
            3.9,
            { ...opts, lookaheadSec: 30 },
          ),
        ).toEqual({
          first: 3,
          end: 6,
          start: 49_000,
          endByte: 96_999,
        });
      },
    );

    it(
      "the last fragment runs to the end of the media, " +
        "never into the trailing index",
      () => {
        expect(planFetch(layout, [[0, 18]], 17, opts)).toEqual({
          first: 9,
          end: 10,
          start: 145_000,
          endByte: 160_999,
        });
      },
    );

    it("nothing left once buffered to the end", () => {
      expect(planFetch(layout, [[0, 19.98]], 15, opts)).toBeNull();
    });

    it("fetches a short final fragment inside the rounding tolerance", () => {
      const brief = { ...layout, duration: 18.03 };
      expect(planFetch(brief, [[0, 18]], 17, opts)?.first).toBe(9);
      expect(planFetch(brief, [[0, 18]], 18, opts)?.first).toBe(9);
      expect(planFetch(brief, [[0, 18.03]], 17, opts)).toBeNull();
    });

    it(
      "a buffered edge a hair short of a fragment " +
        "boundary doesn't re-fetch the fragment before it",
      () => {
        // AAC frame rounding: the range may end at 3.9977 rather than 4.
        expect(planFetch(layout, [[0, 3.9977]], 1, opts)?.first).toBe(2);
      },
    );

    it(
      "a playhead slightly past the end " + "of its range counts as unbuffered",
      () => {
        expect(planFetch(layout, [[0, 4]], 4.5, opts)).toEqual({
          first: 2,
          end: 3,
          start: 33_000,
          endByte: 48_999,
        });
      },
    );

    it("works on the real 190 s episode's index", () => {
      const index = parseMfra(REAL_MFRA, REAL_MFRA_OFFSET, REAL_TIMESCALE)!;
      const real: StreamLayout = {
        starts: index.entries.map((e) => e.timeTicks / REAL_TIMESCALE),
        offsets: index.entries.map((e) => e.moofOffset),
        mediaEnd: REAL_MFRA_OFFSET,
        duration: 190,
      };
      const p = planFetch(real, [], 120, opts)!;
      expect(real.starts[p.first]).toBeLessThanOrEqual(120);
      expect(real.starts[p.first + 1]).toBeGreaterThan(120);
      expect(p.start).toBe(real.offsets[p.first]);
    });
  },
);

describe("planEviction — stay under browser buffer limits", () => {
  it("drops what is well behind the playhead", () => {
    expect(
      planEviction([[0, 100]], 90, { behindSec: 30, aheadSec: 600 }),
    ).toEqual([[0, 60]]);
  });

  it(
    "drops buffered islands far ahead " + "(left over from before a seek back)",
    () => {
      expect(
        planEviction(
          [
            [10, 20],
            [900, 950],
          ],
          12,
          { behindSec: 30, aheadSec: 600 },
        ),
      ).toEqual([[900, 950]]);
    },
  );

  it("keeps everything near the playhead", () => {
    expect(
      planEviction([[50, 80]], 60, { behindSec: 30, aheadSec: 600 }),
    ).toEqual([]);
  });
});

describe("streamDuration — the length declared to the element up front", () => {
  const index = {
    entries: [
      { timeTicks: 0, moofOffset: 709 },
      { timeTicks: 88200, moofOffset: 2000 },
      { timeTicks: 176400, moofOffset: 4000 },
    ],
    timescale: 44100,
  };
  it("prefers the sidx's exact total", () => {
    expect(
      streamDuration(index, { ticks: 5 * 44100, timescale: 44100 }, 9_999),
    ).toBe(5);
  });
  it("else the library's known length", () => {
    expect(streamDuration(index, null, 5_500)).toBe(5.5);
  });
  it("else the last start plus a typical fragment", () => {
    expect(streamDuration(index, null, 0)).toBe(6);
  });
  it("ignores a known length shorter than the last fragment's start", () => {
    expect(streamDuration(index, null, 1_000)).toBe(6);
  });
});

describe(
  "chunkBudget — request size ramps with " + "the audio already buffered ahead",
  () => {
    it(
      "small while the buffer is thin, " +
        "so the next audio lands before the current runs out",
      () => {
        // ~8 KB/s of AAC: 64 KB is ~8 s of audio; at 40 KB/s it downloads in
        // ~1.6 s.
        expect(chunkBudget(0)).toBe(64 * 1024);
        expect(chunkBudget(9)).toBe(64 * 1024);
      },
    );
    it("grows once there is a cushion, to keep request counts low", () => {
      expect(chunkBudget(15)).toBe(128 * 1024);
      expect(chunkBudget(45)).toBe(256 * 1024);
      expect(chunkBudget(600)).toBe(256 * 1024);
    });
  },
);
