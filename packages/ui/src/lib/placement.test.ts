import { expect, it } from "vitest";
import { groups } from "./studyFrequency";
import {
  prompts,
  nextPrompt,
  readPlacement,
  estimateLevel,
  type Answer,
} from "./placement";

it("samples eligible words without repeats or duplicate choices", () => {
  expect(prompts).toHaveLength(60);
  for (const p of prompts) expect(groups[p.band]).toContain(p.word);
  for (const result of ["hit", "miss", "unknown", "skip"] as const) {
    const answers: Answer[] = [];
    for (let i = 0; i < 12; i++) {
      const q = nextPrompt(answers, () => 0.33)!;
      expect(new Set(q.choices).size).toBe(4);
      expect(q.choices).toContain(q.gloss);
      expect(answers.some((a) => a.word === q.word)).toBe(false);
      answers.push({ word: q.word, result });
    }
    expect(nextPrompt(answers)).toBeUndefined();
    const p = { version: 1, answers, at: 1 };
    if (result === "skip") expect(readPlacement(p)).toBeUndefined();
    else expect(readPlacement(p)).toEqual(p);
    expect(
      readPlacement({ ...p, answers: Array(12).fill(answers[0]) }),
    ).toBeUndefined();
  }
});

it("changes difficulty and treats skips as missing evidence", () => {
  const { word, band } = nextPrompt([])!;
  expect(nextPrompt([{ word, result: "hit" }])!.band).toBeGreaterThan(band);
  expect(nextPrompt([{ word, result: "unknown" }])!.band).toBeLessThan(band);
  expect(estimateLevel([{ word, result: "skip" }])).toEqual(estimateLevel([]));
});
