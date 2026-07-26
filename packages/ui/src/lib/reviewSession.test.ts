import { describe, expect, it } from "vitest";
import type { ReviewCard } from "./types";
import {
  buildRatePayload,
  clampSessionSize,
  currentCard,
  DEFAULT_SESSION_SIZE,
  flip,
  isDone,
  keyAction,
  rate,
  startSession,
  summarize,
} from "./reviewSession";

const sense = (senseKey: string, gloss: string) => ({
  senseKey,
  gloss,
  generated: false,
  urgency: 1,
  retrievability: 0.5,
});

const single: ReviewCard = {
  lemma: "nube",
  direction: "comprehension",
  urgency: 1,
  senses: [sense("cloud", "cloud")],
};

const multi: ReviewCard = {
  lemma: "llevar",
  direction: "comprehension",
  urgency: 2,
  senses: [sense("carry", "to carry"), sense("wear", "to wear")],
};

describe("session flow", () => {
  it("flips then rates through a single-sense card", () => {
    let s = startSession([single]);
    expect(currentCard(s)?.lemma).toBe("nube");
    expect(rate(s, 3).rated).toBeNull(); // rating before flip is a no-op

    s = flip(s);
    const { state, rated } = rate(s, 3);
    expect(rated).toEqual({
      lemma: "nube",
      direction: "comprehension",
      senseKey: "cloud",
      gloss: "cloud",
      rating: 3,
    });
    expect(isDone(state)).toBe(true);
    expect(state.ratings).toHaveLength(1);
  });

  it("advances focus through a multi-sense card, then to the next card", () => {
    let s = startSession([multi, single]);
    s = flip(s);
    expect(s.senseIndex).toBe(0);

    const first = rate(s, 2);
    expect(first.rated?.senseKey).toBe("carry");
    expect(first.state.senseIndex).toBe(1); // focus moved, same card
    expect(first.state.index).toBe(0);
    expect(first.state.flipped).toBe(true);

    const second = rate(first.state, 4);
    expect(second.rated?.senseKey).toBe("wear");
    expect(second.state.index).toBe(1); // card done → next card
    expect(second.state.flipped).toBe(false);
    expect(second.state.senseIndex).toBe(0);
    expect(isDone(second.state)).toBe(false);
  });

  it("ignores out-of-range ratings and rating when done", () => {
    let s = flip(startSession([single]));
    expect(rate(s, 0).rated).toBeNull();
    expect(rate(s, 5).rated).toBeNull();
    s = rate(s, 1).state;
    expect(isDone(s)).toBe(true);
    expect(rate(s, 3).rated).toBeNull();
    expect(flip(s)).toBe(s);
  });
});

describe("keyAction", () => {
  it("maps Space/Enter to flip when unflipped, 1-4 to rate when flipped", () => {
    const unflipped = startSession([multi]);
    expect(keyAction(unflipped, " ")).toEqual({ type: "flip" });
    expect(keyAction(unflipped, "Enter")).toEqual({ type: "flip" });
    expect(keyAction(unflipped, "3")).toBeNull(); // grades need the answer visible

    const flipped = flip(unflipped);
    expect(keyAction(flipped, "1")).toEqual({ type: "rate", rating: 1 });
    expect(keyAction(flipped, "4")).toEqual({ type: "rate", rating: 4 });
    // Space on a flipped card = Good (fast path).
    expect(keyAction(flipped, " ")).toEqual({ type: "rate", rating: 3 });
    expect(keyAction(flipped, "x")).toBeNull();
  });

  it("returns null when the session is over", () => {
    const done = rate(flip(startSession([single])), 3).state;
    expect(keyAction(done, " ")).toBeNull();
  });
});

describe("summarize", () => {
  it("counts ratings per grade", () => {
    let s = flip(startSession([multi]));
    s = rate(s, 1).state;
    s = rate(s, 3).state;
    const summary = summarize(s.ratings);
    expect(summary.total).toBe(2);
    expect(summary.byRating[1]).toBe(1);
    expect(summary.byRating[3]).toBe(1);
    expect(summary.byRating[4]).toBe(0);
  });
});

describe("buildRatePayload", () => {
  it("pairs the review event with a review-context encounter", () => {
    const record = {
      lemma: "llevar",
      direction: "production" as const,
      senseKey: "carry",
      gloss: "to carry",
      rating: 2,
    };
    const p = buildRatePayload(record, "es", 1234, "rid", "eid");
    expect(p.review).toMatchObject({
      id: "rid",
      lang: "es",
      lemma: "llevar",
      senseKey: "carry",
      gloss: "to carry",
      direction: "production",
      rating: 2,
      occurredAtMs: 1234,
    });
    expect(p.encounter).toMatchObject({
      id: "eid",
      surface: "llevar",
      encounterContext: "review_production",
      gloss: "to carry",
      source: "review:session",
    });
  });
});

describe("clampSessionSize", () => {
  it("defaults junk and clamps the range", () => {
    expect(clampSessionSize(undefined)).toBe(DEFAULT_SESSION_SIZE);
    expect(clampSessionSize("20")).toBe(DEFAULT_SESSION_SIZE);
    expect(clampSessionSize(0)).toBe(5);
    expect(clampSessionSize(23.4)).toBe(23);
    expect(clampSessionSize(1000)).toBe(100);
  });
});
