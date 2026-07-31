import { describe, expect, it } from "vitest";
import { clipByteRange, initSegmentEnd, mediaTimescale, mfraSizeFromTail, parseMfra } from "./mp4Index";
import {
  REAL_FILE_SIZE,
  REAL_FRAGMENT_COUNT,
  REAL_INIT,
  REAL_MFRA,
  REAL_MFRA_OFFSET,
  REAL_TIMESCALE,
} from "./__fixtures__/realFragmentedMp4";

describe("against real daemon-produced bytes", () => {
  it("finds the init segment boundary", () => {
    // The fixture IS the init segment, so a moof begins exactly at its end.
    const withMoof = new Uint8Array(REAL_INIT.byteLength + 8);
    withMoof.set(REAL_INIT);
    withMoof.set([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66], REAL_INIT.byteLength); // "moof"
    expect(initSegmentEnd(withMoof)).toBe(709);
  });

  it("returns null for a file with no fragments at all", () => {
    // How a caller learns a plain MP4 cannot use this path — rather than
    // guessing an offset and fetching garbage.
    expect(initSegmentEnd(REAL_INIT)).toBeNull();
    expect(initSegmentEnd(new Uint8Array())).toBeNull();
  });

  it("reads the media timescale from mdhd", () => {
    // 44100, not 1000. Reading these as milliseconds would place every clip
    // ~44x too deep into the episode — a plausible number, so it would look
    // like a sync bug rather than a units bug.
    expect(mediaTimescale(REAL_INIT)).toBe(REAL_TIMESCALE);
  });

  it("reads the mfra size from the trailing mfro", () => {
    expect(mfraSizeFromTail(REAL_MFRA)).toBe(REAL_MFRA.byteLength);
  });

  it("parses every fragment out of the real index", () => {
    const index = parseMfra(REAL_MFRA, REAL_MFRA_OFFSET, REAL_TIMESCALE);
    expect(index).not.toBeNull();
    expect(index!.entries).toHaveLength(REAL_FRAGMENT_COUNT);

    // First fragment starts at t=0, immediately after the init segment.
    expect(index!.entries[0]).toEqual({ timeTicks: 0, moofOffset: 709 });

    // Monotonic in both time and offset — a parser that mis-read the packed
    // size field would produce a jumbled table that still "looked" numeric.
    for (let i = 1; i < index!.entries.length; i++) {
      expect(index!.entries[i].timeTicks).toBeGreaterThan(index!.entries[i - 1].timeTicks);
      expect(index!.entries[i].moofOffset).toBeGreaterThan(index!.entries[i - 1].moofOffset);
    }
    // Every offset lands inside the file.
    for (const e of index!.entries) expect(e.moofOffset).toBeLessThan(REAL_FILE_SIZE);

    // ~2s fragments, as condense::FRAGMENT_ARGS asks for.
    const secondStartMs = (index!.entries[1].timeTicks / REAL_TIMESCALE) * 1000;
    expect(secondStartMs).toBeGreaterThan(1800);
    expect(secondStartMs).toBeLessThan(2200);
  });
});

describe("clipByteRange", () => {
  const index = parseMfra(REAL_MFRA, REAL_MFRA_OFFSET, REAL_TIMESCALE)!;

  it("fetches a tiny fraction of the file for a few seconds of audio", () => {
    // The entire point of the format change. A 3s line out of a 3 MB episode.
    const r = clipByteRange(index, REAL_FILE_SIZE, 60_000, 63_000)!;
    expect(r).not.toBeNull();
    const bytes = r.end - r.start;
    expect(bytes).toBeLessThan(200_000);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes / REAL_FILE_SIZE).toBeLessThan(0.07);
  });

  it("starts at or before the requested moment, never after", () => {
    // Fragments are the smallest independently decodable unit, so the range
    // must begin on one. Starting after startMs would clip the front off the
    // line — the words the learner is being asked about.
    for (const startMs of [0, 1_500, 30_000, 100_000, 189_000]) {
      const r = clipByteRange(index, REAL_FILE_SIZE, startMs, startMs + 2_000);
      expect(r).not.toBeNull();
      expect(r!.fragmentStartMs).toBeLessThanOrEqual(startMs);
      expect(r!.start).toBeLessThan(r!.end);
    }
  });

  it("runs to the end of the file for a clip in the last fragment", () => {
    // There is no following moof to bound it, and the mfra must not be
    // included — it is not media data.
    const r = clipByteRange(index, REAL_MFRA_OFFSET, 189_500, 191_000)!;
    expect(r.end).toBe(REAL_MFRA_OFFSET);
  });

  it("rejects a range it cannot place", () => {
    expect(clipByteRange(index, REAL_FILE_SIZE, 5_000, 5_000)).toBeNull();
    expect(clipByteRange(index, REAL_FILE_SIZE, 9_000, 1_000)).toBeNull();
    expect(clipByteRange({ entries: [], timescale: 44100 }, 100, 0, 1)).toBeNull();
  });
});
