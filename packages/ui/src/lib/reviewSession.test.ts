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
  undo,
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

describe("undo", () => {
  it("is the exact inverse of rate, on a single-sense card", () => {
    let s = startSession([single, { ...single, lemma: "sol" }]);
    s = flip(s);
    s = rate(s, 3).state;
    expect(s.index).toBe(1);
    expect(s.ratings).toHaveLength(1);

    const { state, undone } = undo(s);
    expect(undone?.lemma).toBe("nube");
    expect(state.index).toBe(0);
    expect(state.senseIndex).toBe(0);
    expect(state.ratings).toHaveLength(0);
    // Re-rating from here reproduces the original transition exactly.
    expect(rate(state, 1).state.index).toBe(1);
  });

  it("comes back FLIPPED, so a seen answer is not re-hidden", () => {
    // Re-hiding would invite grading a recall the user has already been
    // given, and the scheduler would believe it.
    let s = flip(startSession([single]));
    s = rate(s, 3).state;
    expect(undo(s).state.flipped).toBe(true);
  });

  it("steps back one SENSE inside a multi-sense card", () => {
    let s = flip(startSession([multi]));
    s = rate(s, 3).state; // rated "carry"
    expect(s.senseIndex).toBe(1);

    const { state, undone } = undo(s);
    expect(undone?.senseKey).toBe("carry");
    expect(state.index).toBe(0);
    expect(state.senseIndex).toBe(0);
  });

  it("steps back across a card boundary into the previous card's LAST sense", () => {
    let s = flip(startSession([multi, single]));
    s = rate(s, 3).state; // carry
    s = rate(s, 3).state; // wear → advances to card 2
    expect(s.index).toBe(1);

    const { state } = undo(s);
    expect(state.index).toBe(0);
    // The second sense of llevar, not the first.
    expect(state.senseIndex).toBe(1);
  });

  it("is a no-op with nothing rated yet", () => {
    const s = startSession([single]);
    const { state, undone } = undo(s);
    expect(undone).toBeNull();
    expect(state).toBe(s);
  });

  it("unwinds a finished session back into it", () => {
    let s = flip(startSession([single]));
    s = rate(s, 3).state;
    expect(isDone(s)).toBe(true);

    const { state } = undo(s);
    expect(isDone(state)).toBe(false);
    expect(currentCard(state)?.lemma).toBe("nube");
  });

  it("round-trips a whole session without drifting", () => {
    // The property that matters: rate everything, undo everything, and the
    // cursor must land exactly where it started.
    const cards = [multi, single, multi];
    let s = startSession(cards);
    const total = cards.reduce((n, c) => n + c.senses.length, 0);
    for (let i = 0; i < total; i++) {
      if (!s.flipped) s = flip(s);
      s = rate(s, 3).state;
    }
    expect(s.ratings).toHaveLength(total);

    for (let i = 0; i < total; i++) s = undo(s).state;
    expect(s.ratings).toHaveLength(0);
    expect(s.index).toBe(0);
    expect(s.senseIndex).toBe(0);
  });
});

describe("keyAction previous-card", () => {
  it("binds the left arrow, but only with something to go back to", () => {
    const fresh = flip(startSession([single]));
    expect(keyAction(fresh, "ArrowLeft")).toBeNull();

    const rated = rate(fresh, 3).state;
    expect(keyAction(rated, "ArrowLeft")).toEqual({ type: "undo" });
  });

  it("works on an UNFLIPPED card — that is when you notice the mis-tap", () => {
    let s = flip(startSession([single, { ...single, lemma: "sol" }]));
    s = rate(s, 3).state;
    expect(s.flipped).toBe(false);
    expect(keyAction(s, "ArrowLeft")).toEqual({ type: "undo" });
  });

  it("still reaches undo on a finished session", () => {
    let s = flip(startSession([single]));
    s = rate(s, 3).state;
    expect(isDone(s)).toBe(true);
    expect(keyAction(s, "ArrowLeft")).toEqual({ type: "undo" });
  });
});
