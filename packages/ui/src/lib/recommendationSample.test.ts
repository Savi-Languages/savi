import { expect, it } from "vitest";
import { sampleLines, evaluateSample } from "./recommendationSample";
const prefs = { pace: "Slower", difficulty: "Balanced", practice: true };
it("counts actual timed caption words even without a word array", () => {
  const { words, speed } = sampleLines(
    [
      { text: "茶", startMs: 0, endMs: 2000 },
      { text: "雨", startMs: 1000, endMs: 3000 },
      { text: "（拍手）", startMs: 3000, endMs: 5000 },
      { text: "茶" },
    ],
    "ja",
  );
  expect([...words]).toEqual(["茶", "雨"]);
  expect(speed).toBe(40);
});
it("distinguishes unassessed from assessed vocabulary", () => {
  const sample = sampleLines([{ text: "Vida vida hoy allí" }], "es");
  const index = new Map([
    ["vida", "known"],
    ["hoy", "word_box"],
  ]);
  expect(evaluateSample(sample, index, prefs)).toMatchObject({
    familiar: 50,
    learning: 1,
    tracked: 2,
    unassessed: 1,
  });
  expect(evaluateSample(sample, undefined, prefs).familiar).toBeUndefined();
});
it.each(["Faster", "Slower"])(
  "keeps missing pace below matching titles for %s",
  (pace) => {
    const index = new Map([["tea", "known"]]);
    const score = (speed: number) =>
      evaluateSample({ words: new Set(["tea"]), speed }, index, {
        ...prefs,
        pace,
      }).score;
    expect(score(0)).toBeLessThan(score(100));
    expect(score(0)).toBeLessThan(score(240));
    expect(score(100) > score(240)).toBe(pace === "Slower");
  },
);
