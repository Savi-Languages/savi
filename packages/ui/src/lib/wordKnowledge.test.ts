import { expect, it } from "vitest";
import { updateEvidence, estimateWord, type Evidence } from "./wordKnowledge";
import { prompts, type Placement } from "./placement";

const day = 86_400_000;
const now = day * 1000;
const sample = { word: "仕事", band: 0, now };
function estimate(reading?: Evidence) {
  return estimateWord({ ...sample, evidence: { reading } }, "reading");
}

it("distinguishes unknown evidence from demonstrated difficulty", () => {
  expect(estimate().probability).toBeNull();
  const wrong = updateEvidence(undefined, "again", now);
  const right = updateEvidence(undefined, "good", now);
  expect(estimate(wrong).probability).toBeLessThan(0.3);
  expect(estimate(right).probability).toBeGreaterThan(0.7);
  expect(
    estimateWord({ ...sample, evidence: { reading: right } }, "listening")
      .probability,
  ).toBeNull();
  expect(
    estimateWord({ ...sample, state: "known" }, "production").probability,
  ).toBeNull();
  expect(
    estimateWord({ ...sample, state: "known" }, "reading").probability,
  ).toBeGreaterThan(0.85);
});

it("dampens repeated contact and rewards spaced recall", () => {
  const first = updateEvidence(undefined, "good", now - 6 * day, "1");
  expect(updateEvidence(first, "good", now, "1")).toBe(first);
  const immediate = updateEvidence(first, "good", first.at + 30000);
  const delayed = updateEvidence(first, "good", now);
  expect(estimate(delayed).probability!).toBeGreaterThan(
    estimate(immediate).probability!,
  );
  let e: Evidence | undefined;
  for (let i = 0; i < 8; i++)
    e = updateEvidence(e, "good", now - (8 - i) * day);
  expect(estimate(e).confidence).toBe("high");
  const older = estimateWord(
    { ...sample, evidence: { reading: e }, now: now + 365 * day },
    "reading",
  );
  expect(older.confidence).toBe("low");
  expect(older.probability!).toBeLessThan(estimate(e).probability!);
});

it("distinguishes exposure and sentence grades from word tests", () => {
  const first = updateEvidence(undefined, "exposure", now);
  expect(updateEvidence(first, "exposure", now + 600)).toBe(first);
  let e = first;
  for (let i = 0; i < 99; i++) e = updateEvidence(e, "episodeHit", now);
  expect(estimate(e).confidence).toBe("low");
  expect(estimate(e).probability).toBeLessThan(0.8);
  expect(estimate(updateEvidence(e, "lookup", now)).probability!).toBeLessThan(
    estimate(e).probability!,
  );
});

it("uses the placement estimate without claiming certainty", () => {
  const placement: Placement = {
    version: 1,
    at: 1,
    answers: prompts.slice(0, 12).map(({ word }) => ({ word, result: "hit" })),
  };
  const q = estimateWord({ ...sample, placement }, "reading");
  expect(q.confidence).toBe("low");
  expect(q.probability!).toBeGreaterThan(0.5);
  expect(
    estimateWord({ ...sample, placement }, "listening").probability,
  ).toBeNull();
});
