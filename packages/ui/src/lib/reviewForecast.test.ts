// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { api } from "./instances";
import { learnerKey, observe } from "./localEvidence";
import { readCalibration, correction, calibrated } from "./calibration";
import { reviewForecast } from "./reviewForecast";
import type { ReviewCard } from "./types";

function makeCard(exploration = false, lemma = "食事"): ReviewCard {
  return {
    lemma,
    urgency: 1,
    exploration,
    direction: "comprehension",
    senses: [
      {
        senseKey: "1",
        gloss: "meal",
        generated: false,
        urgency: 1,
        retrievability: 0.9,
      },
    ],
  };
}
beforeEach(() => api.setToken("dev:one"));
afterEach(() => {
  api.setToken("");
  localStorage.clear();
});

it("freezes predictions and counts only committed grades", () => {
  const card = makeCard();
  const score = reviewForecast([card]);
  // The pending first grade is undone. No callback was committed.
  expect(readCalibration().reading.train.n).toBe(0);
  observe(learnerKey(), ["食事"], "reading", "again");
  expect(score.prediction(card)).toBeCloseTo(0.7);
  score.commit(card, 2);
  expect(score.prediction(card)).toBeUndefined();
  score.commit(card, 1);
  expect(readCalibration().reading.train).toMatchObject({
    n: 1,
    raw: 0.7,
    actual: 1,
    adjusted: 0.7,
  });
  expect(readCalibration().production.train.n).toBe(0);
});

it("drops in-flight cross-account updates and isolates directions", () => {
  const card = { ...makeCard(), direction: "production" as const };
  const score = reviewForecast([card]);
  api.setToken("dev:two");
  score.commit(card, 3);
  expect(readCalibration().production.train.n).toBe(0);
  api.setToken("dev:one");
  expect(readCalibration().production.train.n).toBe(0);
  reviewForecast([card]).commit(card, 1);
  expect(readCalibration().production.train.n).toBe(1);
  expect(readCalibration().reading.train.n).toBe(0);
});

it("tests on later random cards without fitting their answers", () => {
  const scheduled = makeCard();
  const random = makeCard(true, "旅行");
  for (let i = 0; i < 19; i++) reviewForecast([scheduled]).commit(scheduled, 1);
  expect(correction(readCalibration(), "reading")).toBe(0);
  reviewForecast([scheduled]).commit(scheduled, 1);
  expect(correction(readCalibration(), "reading")).toBe(-0.1);
  for (let i = 0; i < 100; i++)
    reviewForecast([random]).commit(random, i % 2 ? 1 : 3);
  const stats = readCalibration();
  const check = stats.reading.holdout;
  expect(check.n).toBe(100);
  expect(check.actual).toBe(50);
  expect(check.error / check.n).toBeCloseTo(0.26);
  expect(check.rawError / check.n).toBeCloseTo(0.29);
  expect(stats.reading.train.n).toBe(20);
  expect(correction(stats, "reading")).toBe(-0.1);
  expect(correction(stats, "listening")).toBe(0);
  expect(correction(stats, "production")).toBe(0);
  expect(
    calibrated({ probability: null, confidence: "low" }, "reading", stats)
      .probability,
  ).toBeNull();
});

it("does not double count duplicated cards or expose answers in stats", () => {
  const a = makeCard();
  const b = makeCard();
  const score = reviewForecast([a, b]);
  score.commit(a, 3);
  score.commit(b, 3);
  expect(readCalibration().reading.train.n).toBe(1);
  expect(JSON.stringify(localStorage)).not.toContain(a.lemma);
});
