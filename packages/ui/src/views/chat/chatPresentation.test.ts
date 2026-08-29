import { describe, expect, it } from "vitest";
import type { GlossWord } from "../../lib/types";
import type { SceneState, TranscriptLine } from "../../lib/chat/types";
import { NARRATOR, PLAYER } from "../../lib/chat/types";
import {
  autoGlossed,
  canSpeak,
  coverageLabel,
  glossFor,
  speakerName,
  tokenize,
  toneOf,
} from "./chatPresentation";

const line = (over: Partial<TranscriptLine> = {}): TranscriptLine => ({
  id: "l",
  speaker: "agent",
  say: "¿Tiene una maleta?",
  did: "",
  atMs: 0,
  ...over,
});

const scene = {
  brief: { cast: [{ id: "agent", name: "Lucía" }] },
  coverage: { planned: ["maleta", "facturar"], surfaced: { maleta: "npc" } },
} as unknown as SceneState;

describe("speakerName", () => {
  it("names a character, the learner, and nobody for narration", () => {
    expect(speakerName(scene, line())).toBe("Lucía");
    expect(speakerName(scene, line({ speaker: PLAYER }))).toBe("You");
    expect(speakerName(scene, line({ speaker: NARRATOR }))).toBe("");
  });

  it("falls back to the id for a character the brief forgot", () => {
    expect(speakerName(scene, line({ speaker: "ghost" }))).toBe("ghost");
  });
});

describe("toneOf", () => {
  it("treats a speechless character line as narration", () => {
    // "(she slides the tag across)" is a stage direction whoever said it.
    expect(toneOf(line({ say: "", did: "she slides the tag across" }))).toBe("narration");
    expect(toneOf(line())).toBe("speech");
    expect(toneOf(line({ speaker: PLAYER }))).toBe("player");
  });
});

describe("tokenize", () => {
  it("reproduces the line exactly", () => {
    // A reconstruction that drops a comma reads as a typo in the target
    // language — the last place to introduce one.
    const text = "¿Tiene una maleta, señora? ¡Sí!";
    expect(tokenize(text).map((t) => t.text).join("")).toBe(text);
  });

  it("marks words tappable and punctuation not", () => {
    const tokens = tokenize("¿Sí, claro?");
    expect(tokens.filter((t) => t.word).map((t) => t.text)).toEqual(["Sí", "claro"]);
  });

  it("keeps an apostrophe inside a word", () => {
    expect(tokenize("l'homme").filter((t) => t.word).map((t) => t.text)).toEqual(["l'homme"]);
  });

  it("handles an empty line", () => {
    expect(tokenize("")).toEqual([]);
  });
});

describe("glossFor", () => {
  const words: GlossWord[] = [{ word: "Maleta", lemma: "maleta", gloss: "suitcase" }];
  it("matches case-insensitively on the echoed surface", () => {
    expect(glossFor(words, "maleta")?.gloss).toBe("suitcase");
    expect(glossFor(words, "MALETA")?.gloss).toBe("suitcase");
  });
  it("is undefined for an unglossed word or a missing line", () => {
    expect(glossFor(words, "perro")).toBeUndefined();
    expect(glossFor(undefined, "maleta")).toBeUndefined();
  });
});

describe("autoGlossed", () => {
  it("labels only when asked, only with a label, and only if not known", () => {
    const unknown: GlossWord = { word: "a", gloss: "x" };
    expect(autoGlossed(unknown, true)).toBe(true);
    expect(autoGlossed(unknown, false)).toBe(false);
    expect(autoGlossed({ word: "a" }, true)).toBe(false);
    expect(autoGlossed({ word: "a", gloss: "x", skip: "known" }, true)).toBe(false);
    expect(autoGlossed(undefined, true)).toBe(false);
  });
});

describe("coverageLabel", () => {
  it("reports progress through the plan", () => {
    expect(coverageLabel(scene)).toBe("1/2 words");
  });
  it("says nothing when the scene planned no words", () => {
    expect(coverageLabel({ ...scene, coverage: { planned: [], surfaced: {} } } as SceneState)).toBe("");
    expect(coverageLabel(null)).toBe("");
  });
});

describe("canSpeak", () => {
  it("offers the mic for speech only", () => {
    // A non-verbal action is written in the narration language; transcribing
    // it would garble "I hand over my passport" into dialogue.
    expect(canSpeak("speech", true)).toBe(true);
    expect(canSpeak("action", true)).toBe(false);
    expect(canSpeak("speech", false)).toBe(false);
  });
});
