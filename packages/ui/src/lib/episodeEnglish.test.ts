import { expect, it } from "vitest";
import { alignedEnglish, surroundingDialogue, validEnglishTrack } from "./episodeEnglish";
const source = [
  { startMs: 1000, endMs: 3000, text: "帰ろう。" },
  { startMs: 3200, endMs: 4000, text: "雨が降る。" },
  { startMs: 90000, endMs: 92000, text: "別の場面。" },
];
const track = {
  version: 1,
  language: "en",
  provider: "netflix",
  sourceId: "netflix:123",
  trackId: "en",
  sourceCues: source,
  cues: [
    { startMs: 900, endMs: 2000, text: "Let's go" },
    { startMs: 2000, endMs: 3100, text: "home." },
    { startMs: 3300, endMs: 4100, text: "It is raining." },
  ],
};
it("uses source-time overlaps, combining English cues without pairing by index", () => {
  expect(alignedEnglish(track, source[0])).toBe("Let's go home.");
  expect(alignedEnglish(track, { ...source[0], startMs: 0, endMs: 500 })).toBeUndefined();
  expect(alignedEnglish(track, { ...source[0], text: "違う版" })).toBeUndefined();
});
it("does not align ambiguous overlapping source speech or tiny edge overlaps", () => {
  expect(
    alignedEnglish({ ...track, sourceCues: [source[0], { ...source[0], text: "同時発話" }] }, source[0]),
  ).toBeUndefined();
  expect(
    alignedEnglish({ ...track, cues: [{ startMs: 2950, endMs: 4000, text: "Next scene" }] }, source[0]),
  ).toBeUndefined();
});
it("uses nearby original dialogue and excludes distant condensed clips", () => {
  expect(surroundingDialogue(source, source[0])).toContain("雨が降る。");
  expect(surroundingDialogue(source, source[0])).not.toContain("別の場面。");
});
it("requires a matching episode and authored-English provenance", () => {
  expect(validEnglishTrack(track, "netflix_123")).toBe(true);
  expect(validEnglishTrack(track, "netflix_456")).toBe(false);
  expect(validEnglishTrack({ ...track, language: "en_from_ja" }, "netflix_123")).toBe(false);
  expect(validEnglishTrack({ ...track, cues: [] }, "netflix_123")).toBe(false);
});

it("removes the primary display offset before matching raw platform English", () => {
  const shifted = { ...source[0], startMs: 6000, endMs: 8000 };
  expect(alignedEnglish({ ...track, sourceCues: [shifted], sourceOffsetMs: 5000 }, shifted)).toBe("Let's go home.");
});
