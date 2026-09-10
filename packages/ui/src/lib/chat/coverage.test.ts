import { describe, expect, it } from "vitest";
import type { GlossWord } from "../types";
import {
  carryCoverage,
  coverageComplete,
  coverageRatio,
  covered,
  noteSurfaced,
  remaining,
  startCoverage,
  steerFor,
  STEER_LIMIT,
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
};

const w = (word: string, lemma?: string): GlossWord => ({ word, lemma });

describe("coverage", () => {
  it("normalises planned lemmas to lowercase and dedupes", () => {
    const cov = startCoverage({ ...brief, targets: ["Maleta", "maleta", "facturar"] });
    expect(cov.planned.sort()).toEqual(["facturar", "maleta"]);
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

  it("ignores words the scene never planned for", () => {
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

  it("tracks remaining and the ratio", () => {
    let cov = startCoverage(brief);
    expect(coverageRatio(cov)).toBe(0);
    cov = noteSurfaced(cov, [w("maleta")], "npc");
    expect(remaining(cov).sort()).toEqual(["facturar", "mostrador"]);
    expect(coverageRatio(cov)).toBeCloseTo(1 / 3);
  });

  it("is complete only when every planned word landed", () => {
    let cov = startCoverage(brief);
    expect(coverageComplete(cov)).toBe(false);
    cov = noteSurfaced(cov, [w("maleta"), w("facturar"), w("mostrador")], "npc");
    expect(coverageComplete(cov)).toBe(true);
  });

  it("treats a scene that planned nothing as nothing outstanding", () => {
    const cov = startCoverage({ ...brief, targets: [], beats: [] });
    expect(coverageRatio(cov)).toBe(1);
    expect(coverageComplete(cov)).toBe(false); // nothing planned, nothing to finish
  });

  it("steers toward this beat's own words first, then tops up", () => {
    // The beat's own pull leads; the remainder fills the slots left. Three of
    // them, not two — a scene plays fewer beats than a plan writes, so at two
    // a turn the words in later beats were never reachable at all.
    const cov = startCoverage(brief);
    expect(steerFor(cov, 1, brief)).toEqual(["facturar", "mostrador", "maleta"]);
    expect(steerFor(cov, 1, brief).length).toBe(STEER_LIMIT);
  });

  it("tops up from other outstanding words when the beat has none left", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("maleta")], "npc");
    expect(steerFor(cov, 0, brief).length).toBeGreaterThan(0);
    expect(steerFor(cov, 0, brief)).not.toContain("maleta");
  });

  it("never dangles more than a couple of words at a character", () => {
    // Handed eight words, a character writes a vocabulary list with quotation
    // marks around it.
    const many = { ...brief, targets: ["a", "b", "c", "d", "e"], beats: [{ intent: "x", pull: ["a", "b", "c", "d", "e"] }] };
    expect(steerFor(startCoverage(many), 0, many)).toHaveLength(STEER_LIMIT);
  });

  it("steers nowhere once everything has landed", () => {
    const cov = noteSurfaced(startCoverage(brief), [w("maleta"), w("facturar"), w("mostrador")], "npc");
    expect(steerFor(cov, 0, brief)).toEqual([]);
  });
});

describe("carryCoverage", () => {
  const met = { planned: ["a", "b", "c", "d"], surfaced: { a: "player" as const } };
  const next = { ...brief, targets: ["e", "f"] };

  it("keeps what the learner already produced", () => {
    // A continued scene is the SAME scene. Adopting the new brief's coverage
    // wholesale reset the counter to 0/N as though the last twenty turns had
    // not happened, which is most of why an extension read as a new
    // situation rather than the same one continued.
    expect(carryCoverage(met, next, true).surfaced).toEqual({ a: "player" });
    expect(carryCoverage(met, next, false).surfaced).toEqual({ a: "player" });
  });

  it("grows the pool when the LEARNER asked for more scene", () => {
    const out = carryCoverage(met, next, true);
    expect(out.planned).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("holds the pool's SIZE when the loop extended by itself", () => {
    // Otherwise the exit condition recedes every time it is approached and the
    // scene never ends.
    const out = carryCoverage(met, next, false);
    expect(out.planned).toHaveLength(met.planned.length);
    expect(out.planned).toContain("a");
  });

  it("replaces unreached candidates rather than keeping them all", () => {
    // A word the scene could not reach may be reachable in the next one, so
    // the new brief's candidates take the free slots first.
    const out = carryCoverage(met, next, false);
    expect(out.planned).toContain("e");
    expect(out.planned).toContain("f");
  });

  it("cannot shrink below what has already been met", () => {
    const all = { planned: ["a", "b"], surfaced: { a: "player" as const, b: "npc" as const } };
    const out = carryCoverage(all, { ...brief, targets: ["x", "y", "z"] }, false);
    expect(out.planned.sort()).toEqual(["a", "b"]);
  });
});
