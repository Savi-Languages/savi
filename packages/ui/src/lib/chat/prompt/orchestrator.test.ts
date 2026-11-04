// The orchestrator prompt: what it is told, and when.

import { describe, expect, it } from "vitest";
import {
  buildOrchestratorPrompt,
  parseOrchestratorReply,
  repairNarration,
} from "./orchestrator";
import type { LearnerAct, SceneBrief } from "../types";

const brief: SceneBrief = {
  title: "A Minor Car Accident",
  setting: "A roadside.",
  goal: "Exchange information with the other driver.",
  opening: "You have just been in a minor accident.",
  cast: [
    {
      id: "roberto",
      name: "Roberto",
      role: "driver",
      voice: "shaken",
      knows: "k",
      wants: "w",
    },
  ],
  beats: [],
  targets: [],
  lexicon: [],
};

const prompt = (act: LearnerAct) =>
  buildOrchestratorPrompt({
    brief,
    targetLangName: "Spanish",
    narrationLangName: "English",
    transcript: [],
    act,
    present: brief.cast.map((c) => c.id),
    intent: null,
    remaining: [],
  })
    .messages.map((m) => m.content)
    .join("\n");

describe("buildOrchestratorPrompt", () => {
  it("REQUIRES narration when the player acted", () => {
    // "I check the current situation and decide where to pull over" came back
    // with no narration at all and the other driver talking instead. The rule
    // that caused it — "narration is often none at all" — is true of speech
    // and exactly backwards for an action, where narration is the only answer
    // the player can get.
    const p = prompt({
      mode: "action",
      text: "check the situation and pull over",
    });
    expect(p).toMatch(/Narration is REQUIRED/);
    expect(p).not.toMatch(/often none at all/);
    // And the reply spec stops offering "or empty".
    expect(p).not.toMatch(/or empty/);
  });

  it("lets narration be skipped when the player only spoke", () => {
    const p = prompt({ mode: "speech", text: "¿Está bien?" });
    expect(p).toMatch(/often none at all/);
    expect(p).not.toMatch(/Narration is REQUIRED/);
    expect(p).toMatch(/Leave "narration" empty/);
  });

  it("treats speech that came WITH a gesture as acting", () => {
    // There is a body to adjudicate either way.
    const p = prompt({
      mode: "speech",
      text: "¿Está bien?",
      did: "I point at the bumper",
    });
    expect(p).toMatch(/Narration is REQUIRED/);
  });

  it("still says a private act needs no speakers", () => {
    const p = prompt({ mode: "action", text: "look at my own passport" });
    expect(p).toMatch(/addressed to nobody/);
    expect(p).toMatch(/leave "speakers" empty/);
  });
});

describe("parseOrchestratorReply", () => {
  it("drops a character the scene does not have", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "n",
        speakers: ["roberto", "ghost"],
        goal: "open",
      }),
      [{ id: "roberto", name: "Roberto" }],
    );
    expect(out?.speakers).toEqual(["roberto"]);
  });
});

describe("repairNarration", () => {
  const cast = brief.cast;
  const reply = (narration: string, speakers: string[] = []) => ({
    narration,
    speakers,
    enter: [],
    present: null,
    meanwhile: {},
    focus: {},
    goal: "open" as const,
  });

  it("takes a character's line out of the narration and routes them in", () => {
    // Observed: "María knocks on your door, asking what's happening." Her line
    // arrived as English prose — never spoken in Spanish, never glossed, never
    // counted — and María was never asked to say it.
    const out = repairNarration(
      reply("María knocks on your door, asking what's happening"),
      [
        {
          id: "maria",
          name: "María",
          role: "neighbour",
          voice: "v",
          knows: "k",
          wants: "w",
        },
      ],
    );
    expect(out.narration).toBe("María knocks on your door");
    expect(out.speakers).toEqual(["maria"]);
  });

  it("does not add a speaker twice", () => {
    const out = repairNarration(
      reply("María knocks, asking what's happening", ["maria"]),
      [
        {
          id: "maria",
          name: "María",
          role: "neighbour",
          voice: "v",
          knows: "k",
          wants: "w",
        },
      ],
    );
    expect(out.speakers).toEqual(["maria"]);
  });

  it("still strips the clause when nobody in the cast is named", () => {
    const out = repairNarration(
      reply("someone shouts, asking what happened"),
      cast,
    );
    expect(out.narration).not.toMatch(/asking/);
    expect(out.speakers).toEqual([]);
  });

  it("leaves honest narration exactly as it was", () => {
    const r = reply("The kitchen fills with smoke", ["roberto"]);
    expect(repairNarration(r, cast)).toEqual(r);
  });
});

describe("bringing someone on", () => {
  const sheet = {
    id: "sofia",
    name: "Sofía",
    role: "supervisor",
    voice: "calm",
    knows: "k",
    wants: "w",
  };

  it("lets a newcomer speak on the turn they arrive", () => {
    // Order matters inside the parser: speakers are filtered against the cast,
    // so arrivals have to be read FIRST or the person who just walked in is
    // stripped out of the very reply that introduced them.
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "She steps out.",
        speakers: ["sofia"],
        enter: [sheet],
        goal: "open",
      }),
      [{ id: "agent", name: "Lucía" }],
    )!;
    expect(out.enter.map((p) => p.id)).toEqual(["sofia"]);
    expect(out.speakers).toEqual(["sofia"]);
  });

  it("still drops a speaker who arrives with no sheet", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: ["ghost"],
        enter: [],
        goal: "open",
      }),
      [{ id: "agent", name: "Lucía" }],
    )!;
    expect(out.speakers).toEqual([]);
  });

  it("ignores an arrival who is already in the scene", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        enter: [{ ...sheet, id: "agent" }],
        goal: "open",
      }),
      [{ id: "agent", name: "Lucía" }],
    )!;
    expect(out.enter).toEqual([]);
  });

  it("refuses the reserved ids", () => {
    // A persona on `player` would take over the learner's own channel.
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        enter: [
          { ...sheet, id: "player" },
          { ...sheet, id: "narrator" },
        ],
        goal: "open",
      }),
      [{ id: "agent", name: "Lucía" }],
    )!;
    expect(out.enter).toEqual([]);
  });

  it("treats a reply with no arrivals as none", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({ narration: "x", speakers: [], goal: "open" }),
      [],
    )!;
    expect(out.enter).toEqual([]);
  });
});

describe("the cacheable prefix", () => {
  const base = {
    brief,
    targetLangName: "Spanish",
    narrationLangName: "English",
    transcript: [],
    present: brief.cast.map((c) => c.id),
    intent: null,
    remaining: [],
  };

  it("does not flip the system message with the act", () => {
    // The acted/spoke rule used to live in the system message, so the prefix
    // alternated between two texts and a cache keyed on it missed on every
    // switch. It is per-turn content and lives with the turn now.
    const spoke = buildOrchestratorPrompt({
      ...base,
      act: { mode: "speech", text: "hola" },
    });
    const acted = buildOrchestratorPrompt({
      ...base,
      act: { mode: "action", text: "I wave" },
    });
    expect(spoke.messages[0].content).toBe(acted.messages[0].content);
    expect(acted.messages[1].content).toMatch(/Narration is REQUIRED/);
    expect(spoke.messages[1].content).not.toMatch(/Narration is REQUIRED/);
  });

  it("marks the system message as the cache breakpoint", () => {
    const req = buildOrchestratorPrompt({
      ...base,
      act: { mode: "speech", text: "hola" },
    });
    expect(req.messages[0].cache).toBe(true);
    expect(req.messages[0].content).toContain("Reply as JSON");
  });
});

describe("an arrival who is already here", () => {
  // Observed live: the cast listed `vecina — Rosa, your neighbour`, and when
  // Rosa knocked the orchestrator entered her again as `rosa`. Two Rosas, one
  // with an empty memory. Matched by name; the orchestrator's `rosa` routes to
  // the Rosa who was already here.
  const cast = [
    { id: "vecina", name: "Rosa" },
    { id: "esposo", name: "Martín" },
  ];
  const rosaAgain = {
    id: "rosa",
    name: "Rosa",
    role: "nurse",
    voice: "v",
    knows: "k",
    wants: "w",
  };

  it("is not entered twice", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        enter: [rosaAgain],
        goal: "open",
      }),
      cast,
    )!;
    expect(out.enter).toEqual([]);
  });

  it("has what was said about the duplicate routed to the original", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: ["rosa"],
        enter: [rosaAgain],
        goal: "open",
      }),
      cast,
    )!;
    expect(out.speakers).toEqual(["vecina"]);
  });

  it("matches the name regardless of case or spacing", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        enter: [{ ...rosaAgain, name: " rosa " }],
        goal: "open",
      }),
      cast,
    )!;
    expect(out.enter).toEqual([]);
  });
});

describe("meanwhile", () => {
  const cast = [
    { id: "jorge", name: "Jorge" },
    { id: "vecina", name: "Rosa" },
  ];
  it("is read per character and trimmed", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        meanwhile: { jorge: "  Jorge checked the basement. " },
        goal: "open",
      }),
      cast,
    )!;
    expect(out.meanwhile).toEqual({ jorge: "Jorge checked the basement." });
  });
  it("drops an unknown character and an empty note", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        meanwhile: { ghost: "x", jorge: "" },
        goal: "open",
      }),
      cast,
    )!;
    expect(out.meanwhile).toEqual({});
  });
  it("routes a duplicate arrival's note to the original", () => {
    const rosaAgain = {
      id: "rosa",
      name: "Rosa",
      role: "r",
      voice: "v",
      knows: "k",
      wants: "w",
    };
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: [],
        enter: [rosaAgain],
        meanwhile: { rosa: "Rosa fetched her kit." },
        goal: "open",
      }),
      cast,
    )!;
    expect(out.meanwhile).toEqual({ vecina: "Rosa fetched her kit." });
  });
  it("is empty when absent", () => {
    expect(
      parseOrchestratorReply(
        JSON.stringify({ narration: "", speakers: [], goal: "open" }),
        cast,
      )!.meanwhile,
    ).toEqual({});
  });
});

describe("focus", () => {
  const cast = [
    { id: "jorge", name: "Jorge" },
    { id: "maria", name: "María" },
  ];
  const register = ["riesgo", "medida", "cubrir"];

  it("is one register word per named speaker", () => {
    const out = parseOrchestratorReply(
      JSON.stringify({
        narration: "",
        speakers: ["jorge"],
        focus: { jorge: "Medida" },
        goal: "open",
      }),
      cast,
      register,
    )!;
    expect(out.focus).toEqual({ jorge: "medida" });
  });

  it(
    "drops a word outside the register, " + "and a speaker who was not named",
    () => {
      const out = parseOrchestratorReply(
        JSON.stringify({
          narration: "",
          speakers: ["jorge"],
          focus: { jorge: "tubería", maria: "riesgo" },
          goal: "open",
        }),
        cast,
        register,
      )!;
      expect(out.focus).toEqual({});
    },
  );

  it("is empty when absent", () => {
    expect(
      parseOrchestratorReply(
        JSON.stringify({ narration: "", speakers: ["jorge"], goal: "open" }),
        cast,
        register,
      )!.focus,
    ).toEqual({});
  });
});

describe("who the player is answering", () => {
  const base = {
    brief,
    targetLangName: "Spanish",
    narrationLangName: "English",
    transcript: [],
    present: brief.cast.map((c) => c.id),
    intent: null,
    remaining: [],
  };
  it("names the last speaker, and whether they asked something", () => {
    const req = buildOrchestratorPrompt({
      ...base,
      act: { mode: "speech", text: "No, la del sótano" },
      lastSpeaker: { id: brief.cast[0].id, asked: true },
    });
    expect(req.messages[1].content).toMatch(
      /Last to speak to the player: .* — who asked them something/,
    );
    expect(req.messages[0].content).toMatch(
      /A reply goes to whoever the player is answering/,
    );
  });
});

// ── The two clauses that had no test ────────────────────────────────────────
//
// `Planned for this moment` and `The register — …` were the only parts of this
// prompt nothing asserted, and they are exactly the two whose interpolations
// were lifted into locals to get a 225-column line under 80. Asserted
// verbatim, so a restructuring that changed the WORDS cannot pass.

describe("the planned beat and the register", () => {
  const withPlan = (intent: string | null, remaining: string[]) =>
    buildOrchestratorPrompt({
      brief,
      targetLangName: "Spanish",
      narrationLangName: "English",
      transcript: [],
      act: { mode: "speech", text: "hola" } as LearnerAct,
      present: brief.cast.map((c) => c.id),
      intent,
      remaining,
    })
      .messages.map((m) => m.content)
      .join("\n");

  it("states the planned beat verbatim", () => {
    expect(withPlan("the driver asks for insurance", [])).toContain(
      "\n\nPlanned for this moment: the driver asks for insurance",
    );
  });

  it("states the register verbatim", () => {
    expect(withPlan(null, ["seguro", "matrícula"])).toContain(
      "\n\nThe register — words the player is practising, all of which " +
        "belong here: seguro, matrícula",
    );
  });

  it("says neither when there is nothing to say", () => {
    const p = withPlan(null, []);
    expect(p).not.toContain("Planned for this moment");
    expect(p).not.toContain("The register —");
  });
});
