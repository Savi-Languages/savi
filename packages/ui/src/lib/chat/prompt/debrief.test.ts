import { describe, expect, it } from "vitest";
import type { Coverage, TranscriptLine } from "../types";
import { PLAYER } from "../types";
import {
  buildDebriefPrompt,
  MAX_NOTES,
  parseDebrief,
  wordReport,
} from "./debrief";
import { buildCorrectionPrompt, parseCorrection } from "./correction";

const coverage: Coverage = {
  lexicon: ["maleta", "facturar", "mostrador"],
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
  cast: [
    {
      id: "agent",
      name: "Lucía",
      role: "agent",
      voice: "brisk",
      knows: "k",
      wants: "w",
    },
  ],
  beats: [],
  targets: coverage.lexicon,
  lexicon: coverage.lexicon,
};

describe("wordReport", () => {
  it("separates produced from merely met", () => {
    // Computed, not asked for: a model asked "which words did they use" will
    // confidently list words nobody said, and /v2/gloss already knows.
    expect(wordReport(coverage)).toEqual({
      produced: ["maleta"],
      met: ["facturar"],
    });
  });

  it("does not list what never came up", () => {
    // The lexicon is thirty candidates the scene never promised one by one.
    // "Didn't come up: twenty-five words" is a wall the learner was not owed.
    expect(Object.keys(wordReport(coverage))).toEqual(["produced", "met"]);
  });

  it("is empty for a scene that planned nothing", () => {
    expect(wordReport({ lexicon: [], surfaced: {} })).toEqual({
      produced: [],
      met: [],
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

  it("shows the WHOLE conversation, not just the learner's half", () => {
    // This test used to assert the opposite, and the opposite was the bug: a
    // coach given "fui a recoger mi pasaporte" with the clerk's turns removed
    // explained it as a good way to say you went to DROP OFF your passport.
    // A line out of its conversation is not evidence about the line.
    const text = buildDebriefPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("Aquí tiene mi maleta");
    expect(text).toContain("¿Su pasaporte?");
  });

  it(
    "marks which turns are the learner's, " +
      "since only those are correctable",
    () => {
      const text = buildDebriefPrompt(input)
        .messages.map((m) => m.content)
        .join("\n");
      expect(text).toMatch(/LEARNER: "Aquí tiene mi maleta"/);
      expect(text).toMatch(/only\s+ones you may correct/i);
    },
  );

  it("gives the scene's own goal, so a line can be judged against it", () => {
    const text = buildDebriefPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("Check the bag.");
  });

  it("forbids the model from listing vocabulary", () => {
    const text = buildDebriefPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toMatch(/Never list which vocabulary/i);
  });

  it("bounds the notes by relevance rather than by arithmetic", () => {
    const text = buildDebriefPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toMatch(/only what genuinely mattered/i);
    expect(text).toContain(`Up to ${MAX_NOTES}`);
  });

  it("does not cap the summary at a sentence count", () => {
    // A two-sentence ceiling stopped the coach mid-thought on a scene that
    // had plenty to say. Length is judgement; padding is what the prompt
    // forbids instead.
    const text = buildDebriefPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    // The reply spec no longer states a count. "a clean run needs two
    // sentences" survives elsewhere and should: that is guidance about
    // padding, not a ceiling on what a messy scene may say.
    expect(text).toMatch(/"summary": "<how it went[^"]*"/);
    expect(text).not.toMatch(/<2-3 sentences/);
    expect(text).toMatch(/a messy one needs more/i);
  });

  it("says so plainly when nothing was said", () => {
    const text = buildDebriefPrompt({ ...input, transcript: [] })
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("(nothing was said)");
  });
});

describe("parseDebrief", () => {
  it("reads a well-formed debrief", () => {
    const out = parseDebrief(
      JSON.stringify({
        summary: "You got the bag checked.",
        notes: [
          {
            said: "mi maleta",
            better: "esta maleta",
            why: "More natural here.",
          },
        ],
      }),
    );
    expect(out?.notes).toHaveLength(1);
  });

  it("drops a note missing its correction", () => {
    const out = parseDebrief(
      JSON.stringify({
        summary: "ok",
        notes: [{ said: "x" }, { said: "y", better: "z" }],
      }),
    );
    expect(out?.notes).toHaveLength(1);
  });

  it("caps the notes even when the model sends more", () => {
    const notes = Array.from({ length: MAX_NOTES + 4 }, (_, i) => ({
      said: `a${i}`,
      better: `b${i}`,
    }));
    expect(
      parseDebrief(JSON.stringify({ summary: "s", notes }))?.notes,
    ).toHaveLength(MAX_NOTES);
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
    const text = buildCorrectionPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("¿Su pasaporte?");
    expect(text).toContain("ask if the bag is too heavy");
  });

  it("asks for something a real person would say, not a textbook line", () => {
    const text = buildCorrectionPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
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

describe("what the learner was not there for", () => {
  it("is left out of the debrief's conversation", () => {
    const withNote = [
      ...transcript,
      {
        id: "n1",
        speaker: "narrator",
        say: "",
        did: "Lucía checked the manifest.",
        atMs: 5,
        heardBy: ["agent"],
      },
    ];
    const req = buildDebriefPrompt({
      brief,
      coverage,
      transcript: withNote,
      outcome: "succeeded" as const,
      targetLangName: "Spanish",
      narrationLangName: "English",
    });
    expect(req.messages.map((m) => m.content).join()).not.toContain("manifest");
  });
});
