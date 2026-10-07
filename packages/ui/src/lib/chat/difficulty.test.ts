import { describe, expect, it } from "vitest";
import type { GlossWord } from "../types";
import {
  contentWords,
  DEFAULT_THRESHOLDS,
  glossesToShow,
  MIN_WORDS_TO_JUDGE,
  tooHard,
  unknownRatio,
} from "./difficulty";

const known = (word: string): GlossWord => ({
  word,
  proficiency: 0.95,
  skip: "known",
});
const unknown = (word: string, gloss = `g:${word}`): GlossWord => ({
  word,
  proficiency: 0.1,
  gloss,
});
const fn = (word: string): GlossWord => ({ word, skip: "function-word" });

describe("difficulty", () => {
  it(
    "excludes function words and unanalyzable " + "tokens from the denominator",
    () => {
      // Otherwise "¿Señor García?" reads as 100% unknown and triggers an
      // endless simplify loop on a line that is not hard at all.
      const line = [
        fn("el"),
        { word: "García", skip: "untokenized" as const },
        known("hombre"),
      ];
      expect(contentWords(line)).toHaveLength(1);
      expect(unknownRatio(line, 0.8)).toBe(0);
    },
  );

  it("counts a whole-line analyzer failure as nothing, not everything", () => {
    const line = [
      { word: "a", skip: "no-analyzer" as const },
      { word: "b", skip: "no-analyzer" as const },
    ];
    expect(unknownRatio(line, 0.8)).toBe(0);
    expect(tooHard(line, DEFAULT_THRESHOLDS)).toBe(false);
  });

  it(
    "measures the fraction of content " + "words below the recall threshold",
    () => {
      const line = [known("a"), known("b"), unknown("c"), unknown("d")];
      expect(unknownRatio(line, 0.8)).toBe(0.5);
    },
  );

  it("treats a word marked known as known regardless of its number", () => {
    // The `known` bucket covers marked-known and mature Anki imports, whose
    // proficiency is 0 because nothing ever scheduled them.
    const line = [
      { word: "x", skip: "known" as const, proficiency: 0 },
      unknown("y"),
      known("z"),
      known("w"),
    ];
    expect(unknownRatio(line, 0.8)).toBe(0.25);
  });

  it("does not judge a line too short to mean anything", () => {
    // "¿Cómo?" is one content word; one unknown makes it 100%, which says
    // nothing about the scene's pitch.
    const short = [unknown("cómo")];
    expect(short.length).toBeLessThan(MIN_WORDS_TO_JUDGE);
    expect(tooHard(short, DEFAULT_THRESHOLDS)).toBe(false);
  });

  it("asks for a simpler line above the ratio threshold", () => {
    const hard = [unknown("a"), unknown("b"), unknown("c"), known("d")];
    expect(tooHard(hard, DEFAULT_THRESHOLDS)).toBe(true);
    const fine = [known("a"), known("b"), known("c"), unknown("d")];
    expect(tooHard(fine, DEFAULT_THRESHOLDS)).toBe(false);
  });

  it("honours the learner's own thresholds", () => {
    // ratio 0.5
    const line = [known("a"), known("b"), unknown("c"), unknown("d")];
    expect(tooHard(line, { ...DEFAULT_THRESHOLDS, unknownRatio: 0.6 })).toBe(
      false,
    );
    expect(tooHard(line, { ...DEFAULT_THRESHOLDS, unknownRatio: 0.3 })).toBe(
      true,
    );

    // A stricter recall bar reclassifies a shaky word as unknown.
    const shaky = [
      { word: "x", proficiency: 0.85 },
      known("a"),
      known("b"),
      known("c"),
    ];
    expect(unknownRatio(shaky, 0.8)).toBe(0);
    expect(unknownRatio(shaky, 0.9)).toBe(0.25);
  });

  it("shows no labels unless the learner asked for them", () => {
    // Tapping is the on-demand control; a line pre-labelled everywhere is a
    // translation, not a scene.
    const line = [unknown("a"), known("b")];
    expect(glossesToShow(line, DEFAULT_THRESHOLDS)).toEqual([]);
    expect(
      glossesToShow(line, { ...DEFAULT_THRESHOLDS, autoGloss: true }),
    ).toHaveLength(1);
  });

  it("never offers a label it does not have", () => {
    const line = [{ word: "a", proficiency: 0.1 }]; // no gloss came back
    expect(
      glossesToShow(line, { ...DEFAULT_THRESHOLDS, autoGloss: true }),
    ).toEqual([]);
  });
});
