import { sentenceStart, sentenceWindow } from "@savi/shared/sentence-playback";
import { expect, it } from "vitest";

it("keeps consonants before the cue and the end of the final syllable", () => {
  expect(sentenceWindow(61000, 65000)).toEqual({
    startMs: 60650,
    endMs: 65200,
  });
  expect(sentenceStart(61000)).toBe(60650);
});

it("respects media edges before and after metadata loads", () => {
  expect(sentenceWindow(70, 900, 999)).toEqual({ startMs: 0, endMs: 999 });
  for (const duration of [0, NaN, Infinity])
    expect(sentenceWindow(0, 600, duration)).toEqual({
      startMs: 0,
      endMs: 800,
    });
});

it("does not turn empty or out-of-range cues into playable speech", () => {
  for (const [startMs, endMs] of [
    [0, 0],
    [300, 100],
    [700, 850],
  ])
    expect(sentenceWindow(startMs, endMs, 700)).toEqual({ startMs, endMs });
});
