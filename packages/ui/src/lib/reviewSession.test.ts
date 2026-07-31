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
  currentSenses,
  RELEARN_GAP,
  remaining,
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
    expect(s.slot).toBe(0);

    const first = rate(s, 2);
    expect(first.rated?.senseKey).toBe("carry");
    expect(first.state.slot).toBe(1); // focus moved, same card
    expect(first.state.pos).toBe(0);
    expect(first.state.flipped).toBe(true);

    const second = rate(first.state, 4);
    expect(second.rated?.senseKey).toBe("wear");
    expect(second.state.pos).toBe(1); // card done → next card
    expect(second.state.flipped).toBe(false);
    expect(second.state.slot).toBe(0);
    expect(isDone(second.state)).toBe(false);
  });

  it("ignores out-of-range ratings and rating when done", () => {
    let s = flip(startSession([single]));
    expect(rate(s, 0).rated).toBeNull();
    expect(rate(s, 5).rated).toBeNull();
    // Grade 3, not 1 — an Again re-queues the card, so the session would not
    // be over. That is the relearning behaviour, tested in its own block.
    s = rate(s, 3).state;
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
    expect(s.pos).toBe(1);
    expect(s.ratings).toHaveLength(1);

    const { state, undone } = undo(s);
    expect(undone?.lemma).toBe("nube");
    expect(state.pos).toBe(0);
    expect(state.slot).toBe(0);
    expect(state.ratings).toHaveLength(0);
    // Re-rating from here reproduces the original transition exactly.
    expect(rate(state, 1).state.pos).toBe(1);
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
    expect(s.slot).toBe(1);

    const { state, undone } = undo(s);
    expect(undone?.senseKey).toBe("carry");
    expect(state.pos).toBe(0);
    expect(state.slot).toBe(0);
  });

  it("steps back across a card boundary into the previous card's LAST sense", () => {
    let s = flip(startSession([multi, single]));
    s = rate(s, 3).state; // carry
    s = rate(s, 3).state; // wear → advances to card 2
    expect(s.pos).toBe(1);

    const { state } = undo(s);
    expect(state.pos).toBe(0);
    // The second sense of llevar, not the first.
    expect(state.slot).toBe(1);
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
    expect(s.pos).toBe(0);
    expect(s.slot).toBe(0);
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

describe("relearning", () => {
  it("brings an Again'd card back later in the same session", () => {
    // The point of the whole feature: you must not finish a sitting having
    // failed a word and never once recalled it.
    const deck = Array.from({ length: 12 }, (_, i) => ({ ...single, lemma: `w${i}` }));
    let s = flip(startSession(deck));
    expect(remaining(s)).toBe(12);

    s = rate(s, 1).state; // w0 → Again
    // 11 left plus the repeat.
    expect(remaining(s)).toBe(12);
    expect(s.queue.length).toBe(13);

    // It returns after RELEARN_GAP other presentations, not immediately —
    // an instant re-ask is echo, not retrieval.
    const repeatAt = s.queue.findIndex((p, i) => i > 0 && p.cardIndex === 0);
    expect(repeatAt).toBe(1 + RELEARN_GAP);
  });

  it("keeps a card in the session until it is passed", () => {
    let s = flip(startSession([single]));
    s = rate(s, 1).state;
    expect(isDone(s)).toBe(false);

    // The repeat lands at the end when there is nothing to sit behind.
    s = flip(s);
    expect(currentCard(s)?.lemma).toBe("nube");
    s = rate(s, 1).state;
    expect(isDone(s)).toBe(false);

    s = flip(s);
    s = rate(s, 3).state;
    expect(isDone(s)).toBe(true);
    // Every attempt is recorded, not just the last.
    expect(s.ratings).toHaveLength(3);
  });

  it("re-asks only the sense that failed", () => {
    // Re-grading senses you got right would be busywork AND would re-rate
    // them, feeding the scheduler attempts the user never made.
    let s = flip(startSession([multi]));
    s = rate(s, 1).state; // "carry" → Again
    s = rate(s, 3).state; // "wear"  → Good, card done
    expect(isDone(s)).toBe(false);

    expect(currentSenses(s)).toEqual([0]);
    s = flip(s);
    expect(s.ratings).toHaveLength(2);
    const { rated } = rate(s, 3);
    expect(rated?.senseKey).toBe("carry");
  });

  it("brings a word back ONCE when two of its senses fail", () => {
    let s = flip(startSession([multi]));
    s = rate(s, 1).state; // carry → Again
    s = rate(s, 1).state; // wear  → Again
    const repeats = s.queue.filter((p, i) => i > 0 && p.cardIndex === 0);
    expect(repeats).toHaveLength(1);
    expect(repeats[0].senses).toEqual([0, 1]);
  });

  it("undo removes the repeat the rating created", () => {
    // "As if it never happened" has to include the queue once a rating can
    // change the running order.
    const deck = Array.from({ length: 12 }, (_, i) => ({ ...single, lemma: `w${i}` }));
    let s = flip(startSession(deck));
    const before = s.queue.length;

    s = rate(s, 1).state;
    expect(s.queue.length).toBe(before + 1);

    const { state } = undo(s);
    // The repeat is gone too.
    expect(state.queue.length).toBe(before);
    expect(state.pos).toBe(0);
    expect(state.ratings).toHaveLength(0);
  });

  it("a passing grade queues nothing", () => {
    let s = flip(startSession([single]));
    const n = s.queue.length;
    for (const grade of [2, 3, 4]) {
      expect(rate(flip(startSession([single])), grade).state.queue.length).toBe(n);
    }
  });
});

describe("keyAction replay", () => {
  it("binds P in every state a card is on screen", () => {
    // Hearing a word again is never a decision, so it never competes with
    // one — before the flip, after it, and mid-way through a multi-sense card.
    const fresh = startSession([single]);
    expect(keyAction(fresh, "p")).toEqual({ type: "replay" });
    expect(keyAction(fresh, "P")).toEqual({ type: "replay" });

    const flipped = flip(fresh);
    expect(keyAction(flipped, "p")).toEqual({ type: "replay" });

    const midCard = rate(flip(startSession([multi])), 3).state;
    expect(keyAction(midCard, "p")).toEqual({ type: "replay" });
  });

  it("goes quiet once the session is over", () => {
    const done = rate(flip(startSession([single])), 3).state;
    expect(isDone(done)).toBe(true);
    expect(keyAction(done, "p")).toBeNull();
    expect(keyAction(done, "o")).toBeNull();
  });

  it("binds O to the example line, in the same states as P", () => {
    // `o` sits next to `p`: the same gesture at two scales — the word, and the
    // sentence it was heard in.
    const fresh = startSession([single]);
    expect(keyAction(fresh, "o")).toEqual({ type: "replay-line" });
    expect(keyAction(fresh, "O")).toEqual({ type: "replay-line" });
    expect(keyAction(flip(fresh), "o")).toEqual({ type: "replay-line" });
    // Distinct actions: the view speaks a word for one and a sentence for the
    // other, and in production mode it withholds both until the flip.
    expect(keyAction(fresh, "p")).not.toEqual(keyAction(fresh, "o"));
  });

  it("does not shadow the grade keys or the flip", () => {
    const flipped = flip(startSession([single]));
    expect(keyAction(flipped, "3")).toEqual({ type: "rate", rating: 3 });
    expect(keyAction(startSession([single]), " ")).toEqual({ type: "flip" });
  });
});
