import { describe, expect, it } from "vitest";
import type { TargetWord } from "../types";
import {
  buildPlannerPrompt,
  parsePlannerReply,
  parseSceneBrief,
  SOFT_NPC_CAP,
} from "./planner";

const pool: TargetWord[] = [
  { lemma: "maleta", gloss: "suitcase", direction: "comprehension" },
  { lemma: "facturar", gloss: "to check in", direction: "production" },
  { lemma: "berenjena", gloss: "aubergine", direction: "comprehension" },
];

const input = { targetLangName: "Spanish", narrationLangName: "English", pool };

const brief = {
  title: "Check-in",
  setting: "An airline counter at Ezeiza.",
  goal: "Check the suitcase through to Madrid.",
  opening: "You reach the counter. The agent looks up.",
  cast: [
    {
      id: "agent",
      name: "Lucía",
      role: "check-in agent",
      voice: "brisk",
      knows: "the flight is full",
      wants: "to clear the queue",
    },
  ],
  beats: [
    { intent: "She asks for your passport", pull: ["maleta"] },
    { intent: "The bag is overweight", pull: ["facturar"] },
  ],
  targets: ["maleta", "facturar"],
  lexicon: [],
};

describe("buildPlannerPrompt", () => {
  it("puts the whole candidate pool in the prompt", () => {
    const req = buildPlannerPrompt(input);
    const text = req.messages.map((m) => m.content).join("\n");
    for (const w of pool) expect(text).toContain(w.lemma);
  });

  it("marks production-direction words as ones to elicit", () => {
    const text = buildPlannerPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toMatch(/facturar.*\[aim to elicit\]/);
    expect(text).not.toMatch(/maleta.*\[aim to elicit\]/);
  });

  it("states no quota — a coherent scene beats a full one", () => {
    const text = buildPlannerPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toMatch(/no quota/i);
  });

  it(
    "names the cast cap as a ceiling, " + "and does not minimise towards it",
    () => {
      // The cap was never the problem. "Fewer if the situation doesn't need as
      // many. Only include a character the scene genuinely needs" is two
      // sentences of minimising against one number, and it produced a cast of
      // one nearly every time — an airport with a single official in it.
      const text = buildPlannerPrompt(input)
        .messages.map((m) => m.content)
        .join("\n");
      expect(text).toContain(`${SOFT_NPC_CAP} is the ceiling`);
      expect(text).toMatch(/Two or three characters is normal/);
      expect(text).not.toMatch(
        /only include a character the scene genuinely needs/i,
      );
    },
  );

  it("carries the learner's own request when they gave one", () => {
    const text = buildPlannerPrompt({
      ...input,
      request: "something at a pharmacy",
    })
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("something at a pharmacy");
  });

  it("uses the quality profile and a brief-sized budget", () => {
    const req = buildPlannerPrompt(input);
    expect(req.profile).toBe("quality");
    expect(req.maxTokens).toBeGreaterThan(1000);
    expect(req.label).toBe("planner");
  });

  it(
    "in continue mode carries the prior " + "scene and steers off used words",
    () => {
      const req = buildPlannerPrompt(
        {
          ...input,
          previous: {
            brief,
            recentTranscript: "AGENT: ¿Su pasaporte?",
            covered: ["maleta"],
          },
        },
        "continue",
      );
      const text = req.messages.map((m) => m.content).join("\n");
      expect(text).toContain("Check-in");
      expect(text).toContain("¿Su pasaporte?");
      expect(text).toMatch(/prefer other words: maleta/);
      expect(text).toMatch(/keep going rather than end/i);
    },
  );
});

describe("parseSceneBrief", () => {
  it("accepts a well-formed brief", () => {
    const out = parseSceneBrief(brief);
    expect(out?.title).toBe("Check-in");
    expect(out?.cast[0].id).toBe("agent");
    expect(out?.targets.sort()).toEqual(["facturar", "maleta"]);
  });

  it("rejects a brief with no cast, goal, or opening", () => {
    // Not salvageable the way a stray dialogue line is: everything downstream
    // reads the brief, so a half-parsed one yields a scene with no goal.
    expect(parseSceneBrief({ ...brief, cast: [] })).toBeNull();
    expect(parseSceneBrief({ ...brief, goal: "  " })).toBeNull();
    expect(parseSceneBrief({ ...brief, opening: undefined })).toBeNull();
    expect(parseSceneBrief("not an object")).toBeNull();
  });

  it("slugifies character ids so one character has one spelling", () => {
    const out = parseSceneBrief({
      ...brief,
      cast: [{ ...brief.cast[0], id: "Check-In Agent!" }],
    });
    expect(out?.cast[0].id).toBe("check-in-agent");
  });

  it("drops a target the planner never actually planned a beat for", () => {
    // Naming a word in `targets` without committing a beat to it is not a
    // commitment — and coverage would otherwise report it missing forever.
    const out = parseSceneBrief({
      ...brief,
      targets: ["maleta", "facturar", "berenjena"],
    });
    expect(out?.targets.sort()).toEqual(["facturar", "maleta"]);
  });

  it("drops a cast member claiming a reserved id", () => {
    // Observed live (2026-08-30): asked for the cast, gpt-oss-120b listed
    // `player` among them — reading "who is in this scene" rather than "who do
    // you voice". Left in, that persona takes over the learner's own channel,
    // and the orchestrator naming it as a speaker spawns a call that writes the
    // player's lines.
    const out = parseSceneBrief({
      ...brief,
      cast: [
        {
          id: "player",
          name: "You",
          role: "traveller",
          voice: "",
          knows: "",
          wants: "",
        },
        {
          id: "narrator",
          name: "Narrator",
          role: "",
          voice: "",
          knows: "",
          wants: "",
        },
        brief.cast[0],
      ],
    });
    expect(out?.cast.map((c) => c.id)).toEqual(["agent"]);
  });

  it("rejects a brief whose whole cast was reserved ids", () => {
    // Nothing left to voice — better to retry than to run a scene with no one
    // in it.
    expect(
      parseSceneBrief({
        ...brief,
        cast: [
          {
            id: "player",
            name: "You",
            role: "",
            voice: "",
            knows: "",
            wants: "",
          },
        ],
      }),
    ).toBeNull();
  });

  it("survives a cast member with missing optional fields", () => {
    const out = parseSceneBrief({ ...brief, cast: [{ id: "x", name: "X" }] });
    expect(out?.cast[0]).toEqual({
      id: "x",
      name: "X",
      role: "",
      voice: "",
      knows: "",
      wants: "",
    });
  });

  it("drops a malformed beat without failing the brief", () => {
    const out = parseSceneBrief({
      ...brief,
      beats: [...brief.beats, { pull: ["x"] }],
    });
    expect(out?.beats).toHaveLength(2);
  });
});

describe("parsePlannerReply", () => {
  it("reads a fenced reply wrapped in prose", () => {
    const raw =
      "Here's a scene:\n```json\n" +
      JSON.stringify(brief) +
      "\n```\nHope that works!";
    expect(parsePlannerReply(raw)?.goal).toBe(brief.goal);
  });

  it("returns null for a truncated brief so the caller retries", () => {
    expect(
      parsePlannerReply('{"title":"Check-in","cast":[{"id":"a"'),
    ).toBeNull();
  });
});

describe("targets that coverage can actually match", () => {
  // Coverage matches by LEMMA, against what `/v2/gloss` resolves a surface to.
  // A "target" that is not a pool lemma can therefore never be counted by
  // anything — and since `coverageComplete` needs every planned lemma to
  // surface, one of them also denies the scene its only self-reached ending.
  it("resolves a word written with its article", () => {
    const out = parseSceneBrief(
      { ...brief, beats: [{ intent: "i", pull: ["la maleta"] }] },
      pool,
    )!;
    expect(out.targets).toEqual(["maleta"]);
    expect(out.beats[0].pull).toEqual(["maleta"]);
  });

  it("resolves a phrase down to the pool word inside it", () => {
    const out = parseSceneBrief(
      { ...brief, beats: [{ intent: "i", pull: ["facturar el equipaje"] }] },
      pool,
    )!;
    expect(out.targets).toEqual(["facturar"]);
  });

  it("drops a word the pool does not hold", () => {
    // Honest 1/1 over a 1/2 whose second half was unreachable from the start.
    const out = parseSceneBrief(
      { ...brief, beats: [{ intent: "i", pull: ["maleta", "inventado"] }] },
      pool,
    )!;
    expect(out.targets).toEqual(["maleta"]);
  });

  it("leaves the brief alone when there is no pool to check against", () => {
    const out = parseSceneBrief({
      ...brief,
      beats: [{ intent: "i", pull: ["Inventado"] }],
    })!;
    expect(out.targets).toEqual(["inventado"]);
  });

  it("threads the pool through the reply parser", () => {
    const out = parsePlannerReply(
      JSON.stringify({
        ...brief,
        beats: [{ intent: "i", pull: ["las maletas", "maleta"] }],
      }),
      pool,
    )!;
    expect(out.targets).toEqual(["maleta"]);
  });
});

describe("the lexicon", () => {
  it("asks the planner for it and explains what it is for", () => {
    const text = buildPlannerPrompt(input)
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain('"lexicon"');
    expect(text).toMatch(/register/);
  });

  it("is resolved against the pool like the targets are", () => {
    const out = parseSceneBrief(
      {
        ...brief,
        lexicon: ["la maleta", "berenjena", "inventado", "Facturar"],
      },
      pool,
    )!;
    expect(out.lexicon).toEqual(["maleta", "berenjena", "facturar"]);
  });

  it("is empty, not missing, when the planner left it out", () => {
    expect(parseSceneBrief(brief, pool)!.lexicon).toEqual([]);
  });
});

describe("an empty pool", () => {
  it("resolves every word to nothing — an empty pool is not no pool", () => {
    // Observed: a scene begun before the review session loaded was planned
    // from `[]`, the planner wrote "burst", "pipe", "water", and they went
    // through unchecked because empty was treated as absent.
    const out = parseSceneBrief(
      {
        ...brief,
        beats: [{ intent: "i", pull: ["burst", "pipe"] }],
        lexicon: ["water"],
      },
      [],
    )!;
    expect(out.targets).toEqual([]);
    expect(out.lexicon).toEqual([]);
    expect(out.beats[0].pull).toEqual([]);
  });

  it("tells the planner not to invent words", () => {
    const text = buildPlannerPrompt({ ...input, pool: [] })
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toMatch(/No words are due/);
    expect(text).toMatch(/Do not invent words/);
  });
});

describe("who is there at the opening", () => {
  it("reads the planner's list, restricted to the cast", () => {
    const out = parseSceneBrief(
      { ...brief, present: ["agent", "Ghost"] },
      pool,
    )!;
    expect(out.present).toEqual(["agent"]);
  });
  it("is absent when the planner did not say", () => {
    expect(parseSceneBrief(brief, pool)!.present).toBeUndefined();
  });
});
