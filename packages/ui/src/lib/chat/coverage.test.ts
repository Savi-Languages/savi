import { describe, expect, it } from "vitest";
import type { GlossWord } from "../types";
import {
  carryCoverage,
  covered,
  exhausted,
  noteSurfaced,
  OFFERED_LIMIT,
  remaining,
  startCoverage,
  steerFor,
} from "./coverage";
import type { SceneBrief } from "./types";

const brief: SceneBrief = {
  title: "t",
  setting: "s",
  goal: "g",
  opening: "o",
  cast: [],
  beats: [
    { intent: "one", pull: ["maleta"] },
    { intent: "two", pull: ["facturar", "mostrador"] },
  ],
  targets: ["Maleta", "facturar", "mostrador"],
  // Wider than the targets: words that belong at the counter, none of them
  // promised individually.
  lexicon: ["maleta", "facturar", "mostrador", "pasaporte", "vuelo", "puerta"],
};

const w = (word: string, lemma?: string): GlossWord => ({ word, lemma });

describe("coverage", () => {
  it(
    "puts the targets first, then the rest of the lexicon, lowercased and " +
      "deduped",
    () => {
      const cov = startCoverage(brief);
      expect(cov.lexicon).toEqual([
        "maleta",
        "facturar",
        "mostrador",
        "pasaporte",
        "vuelo",
        "puerta",
      ]);
    },
  );

  it("holds no denominator", () => {
    // It had two — six committed words, then a quota — and both were a number
    // the scene had no business promising. What is left is the register and
    // what landed from it.
    expect(Object.keys(startCoverage(brief)).sort()).toEqual([
      "lexicon",
      "surfaced",
    ]);
  });

  it("credits a CONJUGATED surface via its lemma", () => {
    // The whole reason this runs off /v2/gloss. A surface-keyed check would
    // report every conjugation as a miss — the exact bug SV-40 fixed for
    // glossing.
    const cov = noteSurfaced(
      startCoverage(brief),
      [w("facturé", "facturar")],
      "player",
    );
    expect(covered(cov)).toEqual(["facturar"]);
  });

  it("falls back to the surface when no lemma resolved", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("Maleta")], "npc");
    expect(covered(cov)).toEqual(["maleta"]);
  });

  it("counts a lexicon word that no beat pulled for", () => {
    // The point of the lexicon: a due word that fit the line the character
    // was writing anyway counts, whether or not the plan reached for it.
    const cov = noteSurfaced(startCoverage(brief), [w("pasaporte")], "npc");
    expect(covered(cov)).toEqual(["pasaporte"]);
  });

  it("ignores words outside the lexicon", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("berenjena")], "npc");
    expect(covered(cov)).toEqual([]);
  });

  it("lets the player OUTRANK an npc use, but never the reverse", () => {
    // Being shown a word and reaching for it yourself are different
    // achievements, and the debrief should be able to say which happened.
    let cov = noteSurfaced(startCoverage(brief), [w("maleta")], "npc");
    expect(cov.surfaced.maleta).toBe("npc");
    cov = noteSurfaced(cov, [w("maleta")], "player");
    expect(cov.surfaced.maleta).toBe("player");
    cov = noteSurfaced(cov, [w("maleta")], "npc");
    expect(cov.surfaced.maleta).toBe("player");
  });

  it("tracks what remains, in priority order", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("pasaporte")], "npc");
    expect(remaining(cov)).toEqual([
      "maleta",
      "facturar",
      "mostrador",
      "vuelo",
      "puerta",
    ]);
  });

  it(
    "is exhausted only when there WAS " + "a register and all of it came up",
    () => {
      // One of the two reasons the scene re-plans. A scene that never had a
      // lexicon has nothing to run out of.
      expect(exhausted(startCoverage(brief))).toBe(false);
      const all = noteSurfaced(
        startCoverage(brief),
        brief.lexicon.map((l) => w(l)),
        "npc",
      );
      expect(exhausted(all)).toBe(true);
      expect(
        exhausted(
          startCoverage({ ...brief, targets: [], beats: [], lexicon: [] }),
        ),
      ).toBe(false);
    },
  );

  it("offers this beat's own words first, then the rest of the lexicon", () => {
    const cov = startCoverage(brief);
    expect(steerFor(cov, 1, brief)).toEqual([
      "facturar",
      "mostrador",
      "maleta",
      "pasaporte",
      "vuelo",
      "puerta",
    ]);
  });

  it("narrows as words land", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("maleta")], "npc");
    expect(steerFor(cov, 0, brief)).not.toContain("maleta");
    expect(steerFor(cov, 0, brief).length).toBe(5);
  });

  it("offers the whole register, not three of it", () => {
    // Three was right for a checklist and wrong for a register — see
    // OFFERED_LIMIT. A word picked blind against a line the model was about
    // to write anyway either did not fit or was forced.
    const many = {
      ...brief,
      lexicon: Array.from({ length: 40 }, (_, i) => `w${i}`),
    };
    const out = steerFor(startCoverage(many), 0, many);
    expect(out.length).toBe(OFFERED_LIMIT);
    expect(OFFERED_LIMIT).toBeGreaterThanOrEqual(20);
  });

  it("offers nothing once everything has landed", () => {
    const cov = noteSurfaced(
      startCoverage(brief),
      brief.lexicon.map((l) => w(l)),
      "npc",
    );
    expect(steerFor(cov, 0, brief)).toEqual([]);
  });
});

describe("carryCoverage", () => {
  const met = {
    lexicon: ["a", "b", "c", "d"],
    surfaced: { a: "player" as const },
  };
  const next = { ...brief, targets: ["e", "f"], lexicon: ["e", "f", "g"] };

  it("keeps what the learner already produced", () => {
    // A continued scene is the SAME scene. Adopting the new brief's coverage
    // wholesale reset the counter to zero as though the last twenty turns had
    // not happened, which is most of why an extension read as a new
    // situation rather than the same one continued.
    expect(carryCoverage(met, next).surfaced).toEqual({ a: "player" });
  });

  it("always widens the lexicon — candidates cost nothing", () => {
    expect(carryCoverage(met, next).lexicon).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
    ]);
  });

  it("is no longer exhausted after a refresh", () => {
    const spent = { lexicon: ["a"], surfaced: { a: "npc" as const } };
    expect(exhausted(spent)).toBe(true);
    expect(exhausted(carryCoverage(spent, next))).toBe(false);
  });
});
