import { expect, it } from "vitest";
import { compareTranscript } from "./recommendationComparison";
import { sampleLines, evaluateSample } from "./recommendationSample";

const profile = new Map([
  ["river", "known"],
  ["bridge", "new"],
  ["road", "word_box"],
]);
const prefs = { difficulty: "Balanced", practice: true, pace: "Any speed" };
const compare = (lines: string[], index = profile) =>
  compareTranscript(
    { sentences: lines.map((text) => ({ text })), lang: "en" },
    index,
    new AbortController().signal,
  );

it("distinguishes shelf familiarity and transcript coverage", async () => {
  const first = "River river river bridge";
  const second = "River bridge BRIDGE ｂｒｉｄｇｅ";
  for (const text of [first, second]) {
    const sample = sampleLines([{ text }], "en");
    expect(evaluateSample(sample, profile, prefs).familiar).toBe(50);
  }
  expect(await compare([first])).toMatchObject({
    coverage: 75,
    projected: 100,
    unfamiliar: 1,
    prepare: [{ word: "bridge", count: 1, index: 0 }],
  });
  expect(await compare([second])).toMatchObject({
    coverage: 25,
    projected: 100,
    unfamiliar: 1,
    prepare: [{ word: "bridge", count: 3, index: 0 }],
  });
  const learned = new Map(profile).set("bridge", "known");
  expect(await compare([second], learned)).toMatchObject({
    coverage: 100,
    unfamiliar: 0,
    prepare: [],
  });
});

it("counts later lines and separates unsupported evidence", async () => {
  const lines = [
    ...Array<string>(20).fill("[music] river"),
    "road fog",
    "bridge bridge",
  ];
  const result = await compare(lines);
  expect(result).toMatchObject({
    total: 24,
    known: 20,
    unassessed: 1,
    unfamiliar: 2,
    prepare: [
      { word: "bridge", index: 21, count: 2 },
      { word: "road", index: 20, count: 1 },
    ],
  });
  expect(result.coverage).toBeCloseTo((100 * 20) / 24);
  expect(result.projected).toBeCloseTo((100 * 23) / 24);
});

it("limits the estimate to the three most useful distinct words", async () => {
  const extra = new Map(profile).set("sea", "new").set("sand", "new");
  const result = await compare(["river sand sea road bridge bridge"], extra);
  expect(result.unfamiliar).toBe(4);
  expect(result.prepare.map((item) => item.word)).toEqual([
    "bridge",
    "sand",
    "sea",
  ]);
  // One known occurrence and four covered by the three suggested words.
  expect(result.projected).toBeCloseTo((100 * 5) / 6);
});

it("does not treat missing knowledge as measured zero", async () => {
  for (const text of ["[music]", "?", "fog"]) {
    const result = await compare([text]);
    expect(result.coverage).toBeUndefined();
    expect(result.projected).toBeUndefined();
    expect(result.prepare).toEqual([]);
  }
  expect((await compare(["bridge"])).coverage).toBe(0);
});

it("stops if the learner leaves the comparison", async () => {
  const stop = new AbortController();
  stop.abort();
  await expect(
    compareTranscript(
      { lang: "en", sentences: [{ text: "river" }] },
      profile,
      stop.signal,
    ),
  ).rejects.toThrow();
});
