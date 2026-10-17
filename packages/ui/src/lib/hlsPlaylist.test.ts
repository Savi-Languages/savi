import { describe, expect, it } from "vitest";
import { buildHlsPlaylist } from "./hlsPlaylist";
import { parseMfra } from "./mp4Index";
import { REAL_FILE_SIZE, REAL_MFRA, REAL_MFRA_OFFSET, REAL_TIMESCALE } from "./__fixtures__/realFragmentedMp4";

// The real 190-second daemon episode: init 709 bytes, 95 fragments, mfra last.
const index = parseMfra(REAL_MFRA, REAL_MFRA_OFFSET, REAL_TIMESCALE)!;
const TOTAL_TICKS = Math.round(190.0 * REAL_TIMESCALE);

function segments(m3u8: string) {
  const lines = m3u8.split("\n");
  const out: { dur: number; len: number; at: number; uri: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXTINF:")) continue;
    const dur = Number(lines[i].slice(8).split(",")[0]);
    const [len, at] = lines[i + 1].replace("#EXT-X-BYTERANGE:", "").split("@").map(Number);
    out.push({ dur, len, at, uri: lines[i + 2] });
  }
  return out;
}

describe("buildHlsPlaylist — Apple's single-file fMP4 byte-range layout", () => {
  const m3u8 = buildHlsPlaylist({
    initEnd: 709,
    index,
    mediaEnd: REAL_MFRA_OFFSET,
    totalTicks: TOTAL_TICKS,
    segmentUri: "/drive-audio/abc",
  })!;

  it("is a complete VOD playlist with the init segment mapped", () => {
    expect(m3u8.startsWith("#EXTM3U\n")).toBe(true);
    expect(m3u8).toContain("#EXT-X-PLAYLIST-TYPE:VOD");
    expect(m3u8).toContain('#EXT-X-MAP:URI="/drive-audio/abc",BYTERANGE="709@0"');
    expect(m3u8.trimEnd().endsWith("#EXT-X-ENDLIST")).toBe(true);
  });

  it("tiles every media byte exactly once, from the first moof to the mfra", () => {
    const segs = segments(m3u8);
    expect(segs[0].at).toBe(709);
    for (let i = 1; i < segs.length; i++) expect(segs[i].at).toBe(segs[i - 1].at + segs[i - 1].len);
    const last = segs[segs.length - 1];
    expect(last.at + last.len).toBe(REAL_MFRA_OFFSET);
    expect(segs.every((s) => s.uri === "/drive-audio/abc")).toBe(true);
    // The trailing mfra is index, not media: never inside a segment.
    expect(REAL_MFRA_OFFSET).toBeLessThan(REAL_FILE_SIZE);
  });

  it("groups 2 s fragments into ~6 s segments whose durations sum to the episode", () => {
    const segs = segments(m3u8);
    expect(segs.length).toBeGreaterThan(25);
    expect(segs.length).toBeLessThan(40);
    const sum = segs.reduce((n, s) => n + s.dur, 0);
    expect(sum).toBeCloseTo(190, 1);
    const target = Number(/#EXT-X-TARGETDURATION:(\d+)/.exec(m3u8)![1]);
    // HLS: every EXTINF, rounded, must not exceed the target duration.
    expect(segs.every((s) => Math.round(s.dur) <= target)).toBe(true);
  });

  it("estimates the last segment from the typical fragment when the total is unknown", () => {
    const guessed = buildHlsPlaylist({ initEnd: 709, index, mediaEnd: REAL_MFRA_OFFSET, totalTicks: null, segmentUri: "/x" })!;
    const sum = segments(guessed).reduce((n, s) => n + s.dur, 0);
    expect(Math.abs(sum - 190)).toBeLessThan(2.5);
  });

  it("refuses inputs it cannot describe", () => {
    expect(buildHlsPlaylist({ initEnd: 709, index: { entries: [], timescale: 44100 }, mediaEnd: 1000, totalTicks: null, segmentUri: "/x" })).toBeNull();
    expect(buildHlsPlaylist({ initEnd: 709, index, mediaEnd: 500, totalTicks: TOTAL_TICKS, segmentUri: "/x" })).toBeNull();
  });
});
