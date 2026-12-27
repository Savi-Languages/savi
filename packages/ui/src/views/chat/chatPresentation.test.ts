import { describe, expect, it } from "vitest";
import type { GlossWord } from "../../lib/types";
import type { SceneState, TranscriptLine } from "../../lib/chat/types";
import { NARRATOR, PLAYER } from "../../lib/chat/types";
import {
  autoGlossed,
  canSpeak,
  composeAct,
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
  coverage: { lexicon: ["maleta", "facturar"], surfaced: { maleta: "npc" } },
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
    expect(toneOf(line({ say: "", did: "she slides the tag across" }))).toBe(
      "narration",
    );
    expect(toneOf(line())).toBe("speech");
    expect(toneOf(line({ speaker: PLAYER }))).toBe("player");
  });
});

describe("tokenize", () => {
  it("reproduces the line exactly", () => {
    // A reconstruction that drops a comma reads as a typo in the target
    // language — the last place to introduce one.
    const text = "¿Tiene una maleta, señora? ¡Sí!";
    expect(
      tokenize(text)
        .map((t) => t.text)
        .join(""),
    ).toBe(text);
  });

  it("marks words tappable and punctuation not", () => {
    const tokens = tokenize("¿Sí, claro?");
    expect(tokens.filter((t) => t.word).map((t) => t.text)).toEqual([
      "Sí",
      "claro",
    ]);
  });

  it("keeps an apostrophe inside a word", () => {
    expect(
      tokenize("l'homme")
        .filter((t) => t.word)
        .map((t) => t.text),
    ).toEqual(["l'homme"]);
  });

  it("handles an empty line", () => {
    expect(tokenize("")).toEqual([]);
  });
});

describe("glossFor", () => {
  const words: GlossWord[] = [
    { word: "Maleta", lemma: "maleta", gloss: "suitcase" },
  ];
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
    expect(autoGlossed({ word: "a", gloss: "x", skip: "known" }, true)).toBe(
      false,
    );
    expect(autoGlossed(undefined, true)).toBe(false);
  });
});

describe("coverageLabel", () => {
  it("counts what has landed, with no denominator", () => {
    // The scene owes nobody N words; it offers a register and counts hits.
    expect(coverageLabel(scene)).toBe("1 word");
    expect(
      coverageLabel({
        ...scene,
        coverage: {
          ...scene.coverage,
          surfaced: { maleta: "npc", facturar: "player" },
        },
      }),
    ).toBe("2 words");
  });
  it("says nothing when the scene planned no words", () => {
    expect(
      coverageLabel({
        ...scene,
        coverage: { lexicon: [], surfaced: {} },
      } as SceneState),
    ).toBe("");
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

describe("composeAct", () => {
  it("sends speech alone", () => {
    expect(composeAct("speech", "Hola", "")).toEqual({
      mode: "speech",
      text: "Hola",
    });
  });

  it("sends an action alone", () => {
    expect(composeAct("action", "hand over the ticket", "")).toEqual({
      mode: "action",
      text: "hand over the ticket",
    });
  });

  it("keeps `text` as the SPOKEN half whichever box it was typed in", () => {
    // The crossing this function exists to prevent. In Do mode the primary
    // field is the action, so it must land in `did` — put it in `text` and
    // the stage direction would be glossed and counted as production.
    // ...and `didFirst`, because it was the action that was typed first: the
    // transcript renders it above the line, and the character is told it in
    // that order.
    expect(composeAct("action", "I wave at the clerk", "Disculpe")).toEqual({
      mode: "speech",
      text: "Disculpe",
      did: "I wave at the clerk",
      didFirst: true,
    });
    expect(composeAct("speech", "Disculpe", "I wave at the clerk")).toEqual({
      mode: "speech",
      text: "Disculpe",
      did: "I wave at the clerk",
    });
  });

  it("treats a blank added line as absent", () => {
    expect(composeAct("speech", "Hola", "   ")).toEqual({
      mode: "speech",
      text: "Hola",
    });
  });

  it("refuses an empty primary field", () => {
    expect(composeAct("speech", "  ", "I wave")).toBeNull();
  });
});

describe("tokenize, for a language without spaces", () => {
  const ja = "すみません、パスポートを見せてください。";
  const words = [
    "すみません",
    "パスポート",
    "を",
    "見せ",
    "て",
    "ください",
  ].map((word): GlossWord => ({ word }));

  it("uses the surfaces the server segmented", () => {
    const tokens = tokenize(ja, "ja", words);
    expect(tokens.filter((t) => t.word).map((t) => t.text)).toEqual([
      "すみません",
      "パスポート",
      "を",
      "見せ",
      "て",
      "ください",
    ]);
    // Exactly the original, punctuation included.
    expect(tokens.map((t) => t.text).join("")).toBe(ja);
  });

  it("never offers a whole clause as one word", () => {
    const tokens = tokenize(ja, "ja");
    expect(tokens.map((t) => t.text).join("")).toBe(ja);
    expect(tokens.some((t) => t.word && t.text.includes("、"))).toBe(false);
    expect(
      tokens.some((t) => t.word && t.text === "パスポートを見せてください"),
    ).toBe(false);
  });

  it("leaves a spaced language as it was", () => {
    expect(tokenize("¿Tiene una maleta?", "es").filter((t) => t.word)).toEqual(
      tokenize("¿Tiene una maleta?").filter((t) => t.word),
    );
  });
});
