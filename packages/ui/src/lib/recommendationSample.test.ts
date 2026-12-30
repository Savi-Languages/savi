import { expect, it } from "vitest";
import { sampleLines, evaluateSample } from "./recommendationSample";
const prefs = { pace: "Slower", difficulty: "Balanced", practice: true };

it("ignores isolated length marks as in caption playback", () => {
  const sample = sampleLines(
    [
      { text: "ー", startMs: 0, endMs: 2000 },
      { text: "猫", startMs: 2000, endMs: 3000 },
    ],
    "ja",
  );
  expect([...sample.words]).toEqual(["猫"]);
  expect(sample.speed).toBe(60);
});

it("retains positive pace even below half a word per minute", () => {
  const sample = sampleLines(
    [{ text: "tea", startMs: 0, endMs: 180000 }],
    "en",
  );
  expect(evaluateSample(sample, undefined, prefs).pace).toBeCloseTo(1 / 3);
});

it("counts dialogue without sound labels in mixed cues", () => {
  const sample = sampleLines(
    [{ text: "[applause] hello", startMs: 0, endMs: 1000 }],
    "en",
  );
  expect(
    evaluateSample(
      sample,
      new Map([
        ["hello", "known"],
        ["applause", "word_box"],
      ]),
      prefs,
    ),
  ).toMatchObject({
    pace: 60,
    familiar: 100,
    tracked: 1,
    learning: 0,
  });
  const ja = sampleLines([{ text: "（拍手）猫。" }], "ja-JP");
  expect([...ja.words]).toEqual(["猫"]);
});

it("retains complete long passages within the twenty-line sample", () => {
  const lines = [
    { text: "tea ".repeat(1024), startMs: 0, endMs: 360000 },
    ...Array.from({ length: 19 }, () => ({ text: "tea" })),
    { text: "coffee", startMs: 360000, endMs: 364000 },
  ];
  const sample = sampleLines(lines, "en");
  expect(sample.speed).toBeCloseTo(170.6666667);
  expect([...sample.words]).toEqual(["tea"]);
});

it("keeps vocabulary but excludes damaged timing from pace", () => {
  const sample = sampleLines(
    [
      { text: "tea", startMs: -200, endMs: 500 },
      { text: "cake", startMs: 500, endMs: 700.6 },
      { text: "coffee", startMs: 1000, endMs: 2000 },
      { text: "soup", startMs: 2000, endMs: Infinity },
    ],
    "en",
  );
  expect([...sample.words]).toEqual(["tea", "cake", "coffee", "soup"]);
  expect(sample.speed).toBe(60);
});

it("never invents an assessment from an unsupported bucket", () => {
  const sample = sampleLines([{ text: "tea bread milk" }], "en");
  expect(
    evaluateSample(
      sample,
      new Map([
        ["tea", "new"],
        ["bread", "known"],
        ["milk", "other"],
      ]),
      prefs,
    ),
  ).toMatchObject({ familiar: 50, tracked: 2, unassessed: 1 });
});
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
