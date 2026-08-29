import { describe, expect, it } from "vitest";
import type { Coverage, TranscriptLine } from "../types";
import { PLAYER } from "../types";
import { buildDebriefPrompt, parseDebrief, wordReport } from "./debrief";
import { buildCorrectionPrompt, parseCorrection } from "./correction";

const coverage: Coverage = {
  planned: ["maleta", "facturar", "mostrador"],
  surfaced: { maleta: "player", facturar: "npc" },
};

const transcript: TranscriptLine[] = [
  { id: "1", speaker: "agent", say: "¿Su pasaporte?", did: "", atMs: 0 },
  { id: "2", speaker: PLAYER, say: "Aquí tiene mi maleta", did: "", atMs: 1 },
];

const brief = {
  title: "Check-in",
  setting: "A counter.",
  goal: "Check the bag.",
  opening: "o",
  cast: [],
  beats: [],
  targets: coverage.planned,
};

describe("wordReport", () => {
  it("separates produced, merely met, and missed", () => {
    // Computed, not asked for: a model asked "which words did they use" will
    // confidently list words nobody said, and /v2/gloss already knows.
    expect(wordReport(coverage)).toEqual({
      produced: ["maleta"],
      met: ["facturar"],
      missed: ["mostrador"],
    });
  });

  it("is empty for a scene that planned nothing", () => {
    expect(wordReport({ planned: [], surfaced: {} })).toEqual({
      produced: [],
      met: [],
      missed: [],
    });
  });
});

describe("buildDebriefPrompt", () => {
  const input = {
    brief,
    coverage,
    transcript,
    outcome: "succeeded" as const,
    targetLangName: "Spanish",
    narrationLangName: "English",
  };

  it("shows the model only what the LEARNER said", () => {
    const text = buildDebriefPrompt(input).messages.map((m) => m.content).join("\n");
    expect(text).toContain("Aquí tiene mi maleta");
    expect(text).not.toContain("¿Su pasaporte?");
  });

  it("forbids the model from listing vocabulary", () => {
    const text = buildDebriefPrompt(input).messages.map((m) => m.content).join("\n");
    expect(text).toMatch(/Never list which vocabulary/i);
  });

  it("caps the notes so a debrief is not a red-pen exercise", () => {
    const text = buildDebriefPrompt(input).messages.map((m) => m.content).join("\n");
    expect(text).toMatch(/At most three notes/i);
  });

  it("says so plainly when the learner never spoke", () => {
    const text = buildDebriefPrompt({ ...input, transcript: [] })
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("(they never spoke)");
  });
});

describe("parseDebrief", () => {
  it("reads a well-formed debrief", () => {
    const out = parseDebrief(
      JSON.stringify({
        summary: "You got the bag checked.",
        notes: [{ said: "mi maleta", better: "esta maleta", why: "More natural here." }],
      }),
    );
    expect(out?.notes).toHaveLength(1);
  });

  it("drops a note missing its correction", () => {
    const out = parseDebrief(
      JSON.stringify({ summary: "ok", notes: [{ said: "x" }, { said: "y", better: "z" }] }),
    );
    expect(out?.notes).toHaveLength(1);
  });

  it("caps at three notes even when the model sends more", () => {
    const notes = Array.from({ length: 6 }, (_, i) => ({ said: `a${i}`, better: `b${i}` }));
    expect(parseDebrief(JSON.stringify({ summary: "s", notes }))?.notes).toHaveLength(3);
  });

  it("returns null when there is nothing to show", () => {
    expect(parseDebrief(JSON.stringify({ summary: "", notes: [] }))).toBeNull();
    expect(parseDebrief("not json")).toBeNull();
  });
});

describe("correction", () => {
  const input = {
    intent: "ask if the bag is too heavy",
    transcript,
    targetLangName: "Spanish",
    narrationLangName: "English",
  };

  it("is its own call, so the in-scene prompt has no reason to teach", () => {
    expect(buildCorrectionPrompt(input).label).toBe("correction");
  });

  it("carries the recent conversation for register", () => {
    const text = buildCorrectionPrompt(input).messages.map((m) => m.content).join("\n");
    expect(text).toContain("¿Su pasaporte?");
    expect(text).toContain("ask if the bag is too heavy");
  });

  it("asks for something a real person would say, not a textbook line", () => {
    const text = buildCorrectionPrompt(input).messages.map((m) => m.content).join("\n");
    expect(text).toMatch(/not a textbook sentence/i);
  });

  it("parses a correction and caps alternatives", () => {
    const out = parseCorrection(
      JSON.stringify({
        say: "¿Pesa mucho?",
        why: "Short and normal at a counter.",
        alternatives: ["¿Está muy pesada?", "b", "c", "d"],
      }),
    );
    expect(out?.say).toBe("¿Pesa mucho?");
    expect(out?.alternatives).toHaveLength(3);
  });

  it("returns null without a line to say", () => {
    expect(parseCorrection(JSON.stringify({ why: "because" }))).toBeNull();
  });
});
