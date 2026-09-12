import { describe, expect, it } from "vitest";
import type { GlossWord } from "../types";
import {
  carryCoverage,
  coverageComplete,
  coverageRatio,
  covered,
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
  it("puts the targets first, then the rest of the lexicon, lowercased and deduped", () => {
    const cov = startCoverage(brief);
    expect(cov.lexicon).toEqual(["maleta", "facturar", "mostrador", "pasaporte", "vuelo", "puerta"]);
  });

  it("sets the quota to the number of words the planner wrote beats around", () => {
    // The old commitment's SIZE — six specific words all had to land — kept
    // as the scene's ambition; its membership dropped. Any lexicon word can
    // pay toward it.
    expect(startCoverage(brief).quota).toBe(3);
  });

  it("never asks for more hits than there are words to hit", () => {
    const cov = startCoverage({ ...brief, targets: ["a", "b", "c"], lexicon: [] });
    expect(cov.quota).toBe(3);
    expect(cov.lexicon).toEqual(["a", "b", "c"]);
  });

  it("credits a CONJUGATED surface via its lemma", () => {
    // The whole reason this runs off /v2/gloss. A surface-keyed check would
    // report every conjugation as a miss — the exact bug SV-40 fixed for
    // glossing.
    const cov = noteSurfaced(startCoverage(brief), [w("facturé", "facturar")], "player");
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

  it("measures the ratio against the quota, not the lexicon", () => {
    let cov = startCoverage(brief);
    expect(coverageRatio(cov)).toBe(0);
    cov = noteSurfaced(cov, [w("pasaporte")], "npc");
    expect(remaining(cov)).not.toContain("pasaporte");
    expect(coverageRatio(cov)).toBeCloseTo(1 / 3);
  });

  it("is complete once the quota is met by ANY lexicon words", () => {
    let cov = startCoverage(brief);
    expect(coverageComplete(cov)).toBe(false);
    // None of these is a target. The scene still landed three due words.
    cov = noteSurfaced(cov, [w("pasaporte"), w("vuelo"), w("puerta")], "npc");
    expect(coverageComplete(cov)).toBe(true);
  });

  it("caps the ratio at one when the scene overshoots", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("maleta"), w("vuelo"), w("puerta"), w("pasaporte")], "npc");
    expect(coverageRatio(cov)).toBe(1);
  });

  it("treats a scene that planned nothing as nothing outstanding", () => {
    const cov = startCoverage({ ...brief, targets: [], beats: [], lexicon: [] });
    expect(cov.quota).toBe(0);
    expect(coverageRatio(cov)).toBe(1);
    expect(coverageComplete(cov)).toBe(false); // nothing planned, nothing to finish
  });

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
    const many = { ...brief, lexicon: Array.from({ length: 40 }, (_, i) => `w${i}`) };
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
  const met = { lexicon: ["a", "b", "c", "d"], quota: 3, surfaced: { a: "player" as const } };
  const next = { ...brief, targets: ["e", "f"], lexicon: ["e", "f", "g"] };

  it("keeps what the learner already produced", () => {
    // A continued scene is the SAME scene. Adopting the new brief's coverage
    // wholesale reset the counter to 0/N as though the last twenty turns had
    // not happened, which is most of why an extension read as a new
    // situation rather than the same one continued.
    expect(carryCoverage(met, next, true).surfaced).toEqual({ a: "player" });
    expect(carryCoverage(met, next, false).surfaced).toEqual({ a: "player" });
  });

  it("always widens the lexicon — candidates cost nothing", () => {
    for (const grow of [true, false]) {
      expect(carryCoverage(met, next, grow).lexicon).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    }
  });

  it("raises the quota when the LEARNER asked for more scene", () => {
    expect(carryCoverage(met, next, true).quota).toBe(3 + 2);
  });

  it("holds the quota when the loop extended by itself", () => {
    // Otherwise the exit condition recedes every time it is approached and the
    // scene never ends.
    expect(carryCoverage(met, next, false).quota).toBe(3);
  });

  it("cannot ask for more than the lexicon holds", () => {
    const tiny = { lexicon: ["a"], quota: 1, surfaced: {} };
    const out = carryCoverage(tiny, { ...brief, targets: ["b", "c", "d"], lexicon: [] }, true);
    expect(out.quota).toBe(4);
    expect(out.lexicon).toEqual(["a", "b", "c", "d"]);
  });
});
