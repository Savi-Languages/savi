// The turn loop, played end to end against a scripted model. No network.

import { describe, expect, it } from "vitest";
import { resolveTurn } from "./beat";
import type { ScenePorts, TurnInput } from "./beat";
import { createCast } from "./cast";
import { planTurnCalls, sequentialHops } from "./latency";
import { FakeGloss, FakeLlm } from "./testing/fakeLlm";
import type {
  PersonaSheet,
  SceneBrief,
  SceneState,
  TranscriptLine,
} from "./types";
import { NARRATOR, PLAYER } from "./types";
import { ApiError } from "../api";

const persona = (id: string, name: string): PersonaSheet => ({
  id,
  name,
  role: "agent",
  voice: "brisk",
  knows: "the flight is full",
  wants: "to clear the queue",
});

function brief(cast: PersonaSheet[]): SceneBrief {
  return {
    title: "Check-in",
    setting: "An airline counter.",
    goal: "Check the suitcase through.",
    opening: "You reach the counter.",
    cast,
    beats: [{ intent: "She asks for your passport", pull: ["maleta"] }],
    targets: ["maleta"],
    lexicon: ["maleta"],
  };
}

function scene(cast: PersonaSheet[]): SceneState {
  return {
    id: "scene-1",
    lang: "es",
    brief: brief(cast),
    cast: createCast(cast),
    transcript: [],
    coverage: { lexicon: ["maleta"], surfaced: {} },
    present: cast.map((c) => c.id),
    turn: 0,
    outcome: null,
    startedAtMs: 0,
  };
}

function ports(llm: FakeLlm): ScenePorts {
  let n = 0;
  return {
    llm,
    // Everything known, so no line ever trips the difficulty gate — the
    // steering path has its own tests.
    gloss: new FakeGloss({}, {}, 0) as unknown as ScenePorts["gloss"],
    now: () => 1000,
    id: () => `line-${++n}`,
  };
}

const settings = {
  targetLangName: "Spanish",
  narrationLangName: "English",
  glossLang: "en",
};

function input(
  llm: FakeLlm,
  state: SceneState,
  text: string,
  mode: "speech" | "action" = "speech",
): TurnInput {
  return {
    state,
    act: { mode, text } as TurnInput["act"],
    settings,
    ports: ports(llm),
  };
}

const orchestratorOk = JSON.stringify({
  narration: "",
  speakers: [],
  goal: "open",
});

describe("resolveTurn", () => {
  it("records the learner's own act as the first beat", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "Su pasaporte, por favor.", do: "" }),
      );
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    expect(r.beats[0].speaker).toBe(PLAYER);
    expect(r.beats[0].say).toBe("Hola");
  });

  it("carries a said-and-done act as ONE beat", async () => {
    // Waving while you greet someone is one act. Sent as two turns, the NPC
    // answered the greeting before the wave existed.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const r = await resolveTurn({
      state: scene([persona("agent", "Lucía")]),
      act: { mode: "speech", text: "Disculpe", did: "I wave at the clerk" },
      settings,
      ports: ports(llm),
    });
    const player = r.beats.filter((b) => b.speaker === PLAYER);
    expect(player).toHaveLength(1);
    expect(player[0].say).toBe("Disculpe");
    expect(player[0].did).toBe("I wave at the clerk");
  });

  it(
    "tells the character about BOTH " + "halves of a said-and-done act",
    async () => {
      // A character that heard only the speech reacts to half of what happened.
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
      await resolveTurn({
        state: scene([persona("agent", "Lucía")]),
        act: { mode: "speech", text: "Disculpe", did: "I wave at the clerk" },
        settings,
        ports: ports(llm),
      });
      const prompt = llm.promptsFor("character").join("\n");
      expect(prompt).toContain("Disculpe");
      expect(prompt).toContain("I wave at the clerk");
    },
  );

  it("keeps a stage direction's position in the transcript", async () => {
    const llm = new FakeLlm().on("orchestrator", orchestratorOk).on(
      "character",
      JSON.stringify({
        say: "El próximo es a las 12:30.",
        do: "looks at the schedule",
        when: "before",
      }),
    );
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "¿Y el próximo?"),
    );
    const spoken = r.beats.find((b) => b.speaker === "agent");
    expect(spoken?.didFirst).toBe(true);
  });

  it("defaults a stage direction to after the line", async () => {
    // What every reply rendered as before `when` existed, and the commoner
    // order — so a model that omits the field changes nothing.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", do: "she nods" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Gracias"),
    );
    expect(r.beats.find((b) => b.speaker === "agent")?.didFirst).toBe(false);
  });

  it(
    "retries ONCE when the beat breaks its shape, " + "and keeps the fix",
    async () => {
      // The whole beat narrated into `do`, dialogue and all — the failure seen
      // in the field. The line would otherwise never be spoken, never glossed,
      // never counted, and would render in the wrong language.
      const llm = new FakeLlm().on("orchestrator", orchestratorOk).on(
        "character",
        JSON.stringify({
          say: "",
          do: 'María frunce el ceño y dice, "¿Podría repetir?"',
        }),
        JSON.stringify({ say: "¿Podría repetir?", do: "frunce el ceño" }),
      );
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "Lucía")]), "Hola"),
      );

      const retries = llm.labels().filter((l) => l.endsWith(":retry"));
      expect(retries).toHaveLength(1);
      const spoken = r.beats.find((b) => b.speaker === "agent");
      expect(spoken?.say).toBe("¿Podría repetir?");
      expect(spoken?.did).toBe("frunce el ceño");
    },
  );

  it(
    "tells the model what was actually wrong, " + "not the rules again",
    async () => {
      // The rules were already in the prompt it just broke.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on(
          "character",
          JSON.stringify({ say: "María: Hola.", do: "" }),
          JSON.stringify({ say: "Hola.", do: "" }),
        );
      await resolveTurn(input(llm, scene([persona("agent", "Lucía")]), "Hola"));
      const ask = llm.promptsFor("character:agent:retry").join("\n");
      expect(ask).toMatch(/name and a colon/i);
    },
  );

  it("spends no retry on a well-formed beat", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "¿Tiene equipaje?", do: "she looks up" }),
      );
    await resolveTurn(input(llm, scene([persona("agent", "Lucía")]), "Hola"));
    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(0);
  });

  it("repairs anyway when the retry breaks the contract too", async () => {
    // A retry is a chance, not a guarantee. Layer 3 is what the learner is
    // actually protected by — and it must not turn into a retry loop.
    const bad = JSON.stringify({
      say: "",
      do: 'ella dice, "Son treinta euros."',
    });
    const alsoBad = JSON.stringify({
      say: "Lucía: *asiente* Son treinta.",
      do: "",
    });
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", bad, alsoBad);
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "¿Cuánto?"),
    );

    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(1);
    const spoken = r.beats.find((b) => b.speaker === "agent");
    // The first reply is kept (the retry was not better) and repaired.
    expect(spoken?.say).toBe("Son treinta euros.");
    expect(spoken?.say).not.toContain('"');
  });

  it("does not render a JSON object as if it were a line", async () => {
    // A reply that is valid JSON and simply empty has failed on its own terms.
    // Taking it as prose would put {"say":"","do":""} on screen and speak it.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "", do: "" }),
        JSON.stringify({ say: "", do: "" }),
      );
    const seen: TranscriptLine[] = [];
    await expect(
      resolveTurn(input(llm, scene([persona("agent", "Lucía")]), "Hola"), (l) =>
        seen.push(l),
      ),
    ).rejects.toMatchObject({ code: "ai_reply_unusable" });
    // Nobody answered, so the turn fails with the reason — it is not
    // presented as a beat — and nothing JSON-shaped ever reached the screen.
    expect(seen.find((b) => b.speaker === "agent")).toBeUndefined();
  });

  it(
    "answers a spoken turn even when " + "the orchestrator names nobody",
    async () => {
      // The reliably-reproducible hang: first turn of a say-and-do beat, two
      // stages, orchestrator returns no speakers — and the scene simply
      // stopped, with no error and no beat to explain it.
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: [], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "¿Sí, dígame?", do: "" }));
      const r = await resolveTurn({
        state: scene([persona("agent", "Lucía")]),
        act: { mode: "speech", text: "Buenos días", did: "I smile" },
        settings,
        ports: ports(llm),
      });
      expect(r.beats.some((b) => b.speaker === "agent")).toBe(true);
    },
  );

  it("withholds the planned intent from an improvised responder", async () => {
    // The beat intent reads "what happens in this beat", which is often the
    // player's half of it. Handed to a character with no orchestrator framing
    // it, they perform it — which is how a lost-luggage clerk came to say "my
    // luggage isn't here".
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: [], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "¿Sí, dígame?", do: "" }));
    await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "look at the counter",
        "action",
      ),
    );
    const prompt = llm.promptsFor("character").join("\n");
    expect(prompt).not.toContain("She asks for your passport");
    expect(prompt).not.toContain("<designer_note>");
  });

  it("never hands a character the beat plan, named or improvised", async () => {
    // The plan is indexed by TURN NUMBER, so it lags a learner who moves faster
    // than it — and a character handed a stale beat performs it. That is the
    // official who was told the passport was missing and answered "¿Todo bien?
    // ¿Necesita asistencia para reportar la pérdida?": beat two, on schedule,
    // to someone who had already answered it. The orchestrator keeps the plan;
    // it can weigh a beat against what actually happened.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "Su pasaporte.", do: "" }));
    await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "hand over the bag",
        "action",
      ),
    );
    expect(llm.promptsFor("character").join("\n")).not.toContain(
      "She asks for your passport",
    );
    // The orchestrator still gets it.
    expect(llm.promptsFor("orchestrator").join("\n")).toContain(
      "She asks for your passport",
    );
  });

  it("answers as the character last spoken to, not as everybody", async () => {
    const st = scene([persona("agent", "Lucía"), persona("officer", "Ruiz")]);
    st.transcript = [
      { id: "x", speaker: "agent", say: "Hola.", did: "", atMs: 1 },
      { id: "y", speaker: "officer", say: "Su pasaporte.", did: "", atMs: 2 },
    ];
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: [], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "Aquí.", do: "" }));
    const r = await resolveTurn({
      state: st,
      act: { mode: "speech", text: "Sí, claro" },
      settings,
      ports: ports(llm),
    });
    const answered = r.beats.filter(
      (b) => b.speaker !== PLAYER && b.speaker !== "narrator",
    );
    expect(answered.map((b) => b.speaker)).toEqual(["officer"]);
  });

  it("leaves a NARRATED physical act unanswered if nobody reacts", async () => {
    // Not every action needs a reply — as long as something happened. Here
    // the orchestrator described it, so the beat stands on its own.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "You pick up the pen.",
          speakers: [],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "no", do: "" }));
    const r = await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "pick up the pen",
        "action",
      ),
    );
    expect(r.beats.some((b) => b.speaker === "agent")).toBe(false);
    expect(r.beats.some((b) => b.speaker === NARRATOR)).toBe(true);
  });

  it("never lets a turn produce nothing at all", async () => {
    // The second stall: a lone "do" on the first turn, orchestrator answering
    // with neither narration nor speakers. "An action nobody reacts to is a
    // legitimate beat" is only true when the orchestrator NARRATED it.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: [], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const r = await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "hand over the form",
        "action",
      ),
    );
    expect(r.beats.filter((b) => b.speaker !== PLAYER)).not.toHaveLength(0);
  });

  it("survives a orchestrator reply it cannot parse", async () => {
    // A failed parse lands in the same place as an empty answer — narration
    // and speakers both default to nothing — so it stalled identically.
    const llm = new FakeLlm()
      .on("orchestrator", "sorry, I can't help with that")
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const r = await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "hand over the form",
        "action",
      ),
    );
    expect(r.beats.filter((b) => b.speaker !== PLAYER)).not.toHaveLength(0);
  });

  it("keeps a said-and-done beat in the order it was typed", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const r = await resolveTurn({
      state: scene([persona("agent", "Lucía")]),
      act: {
        mode: "speech",
        text: "Buenos días",
        did: "I wave",
        didFirst: true,
      },
      settings,
      ports: ports(llm),
    });
    expect(r.beats[0].didFirst).toBe(true);
    // And the character is told it that way round.
    const prompt = llm.promptsFor("character").join("\n");
    expect(prompt.indexOf("I wave")).toBeLessThan(
      prompt.indexOf("Buenos días"),
    );
  });

  it("delivers the learner's line BEFORE spawning the character", async () => {
    // A character that cannot see what was just said to it answers the
    // previous turn — the most disorienting possible bug.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Sí.", do: "" }));
    await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Quiero facturar"),
    );
    expect(llm.promptsFor("character").join()).toContain("Quiero facturar");
  });

  it(
    "costs ONE round trip for speech " + "at the only character present",
    async () => {
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      const st = scene([persona("agent", "Lucía")]);
      expect(
        sequentialHops(planTurnCalls(st, { mode: "speech", text: "x" })),
      ).toBe(1);
      await resolveTurn(input(llm, st, "Hola"));
      expect(llm.labels().sort()).toEqual(["character:agent", "orchestrator"]);
    },
  );

  it("resolves an ACTION before anyone reacts to it", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "The bag thumps onto the scale.",
          speakers: ["agent"],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "Pesa demasiado.", do: "" }));
    const st = scene([persona("agent", "Lucía")]);
    expect(
      sequentialHops(
        planTurnCalls(st, { mode: "action", text: "lift the bag" }),
      ),
    ).toBe(2);
    // Speech that comes WITH a non-verbal act has something to adjudicate
    // again, so it loses the fast path too.
    expect(
      sequentialHops(
        planTurnCalls(st, { mode: "speech", text: "Hola", did: "I wave" }),
      ),
    ).toBe(2);
    // An empty one is not an act.
    expect(
      sequentialHops(
        planTurnCalls(st, { mode: "speech", text: "Hola", did: "  " }),
      ),
    ).toBe(1);

    const r = await resolveTurn(
      input(llm, st, "lift the bag onto the scale", "action"),
    );
    expect(llm.labels()).toEqual(["orchestrator", "character:agent"]);
    expect(r.beats.map((b) => b.speaker)).toEqual([
      PLAYER,
      "narrator",
      "agent",
    ]);
    expect(r.beats[0].did).toBe("lift the bag onto the scale");
    expect(r.beats[0].say).toBe("");
  });

  it("never issues three sequential calls for three characters", async () => {
    const cast = [persona("a", "A"), persona("b", "B"), persona("c", "C")];
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "",
          speakers: ["a", "b", "c"],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "Hola.", do: "" }));
    const r = await resolveTurn(input(llm, scene(cast), "Buenos días"));
    expect(llm.labels()[0]).toBe("orchestrator");
    expect(llm.labels().filter((l) => l.startsWith("character"))).toHaveLength(
      3,
    );
    expect(r.beats.filter((b) => b.speaker !== PLAYER)).toHaveLength(3);
  });

  it("hands beats to onBeat as they land, for progressive render", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "She looks up.",
          speakers: ["agent"],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const seen: TranscriptLine[] = [];
    await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "espero", "action"),
      (l) => seen.push(l),
    );
    expect(seen.map((l) => l.speaker)).toEqual([PLAYER, "narrator", "agent"]);
  });

  it(
    "retries once when a beat blows the budget, " + "and keeps the shorter one",
    async () => {
      const long = JSON.stringify({
        say: `${"palabra ".repeat(60).trim()}.`,
        do: "",
      });
      const short = JSON.stringify({ say: "Su pasaporte.", do: "" });
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", long, short);
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Hola"),
      );
      expect(llm.labels()).toContain("character:agent:retry");
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
        "Su pasaporte.",
      );
    },
  );

  it(
    "truncates when even the retry is too long, " +
      "rather than shipping a wall",
    async () => {
      const long = JSON.stringify({ say: "Uno. Dos. Tres. Cuatro.", do: "" });
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", long);
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Hola"),
      );
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("Uno. Dos.");
    },
  );

  it(
    "keeps a prose reply rather than " + "losing the scene's momentum",
    async () => {
      // Asymmetric with the scene brief, which fails hard: a line that came
      // back as prose is still a usable line.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", "Su pasaporte, por favor.");
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Hola"),
      );
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
        "Su pasaporte, por favor.",
      );
    },
  );

  it("ignores a character the orchestrator invented", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "",
          speakers: ["agent", "ghost"],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "Sí.", do: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Hola"),
    );
    expect(r.beats.filter((b) => b.speaker === "ghost")).toHaveLength(0);
    expect(llm.labels()).not.toContain("character:ghost");
  });

  it("reports the goal landing and closes the scene", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "She tags the bag.",
          speakers: [],
          goal: "succeeded",
        }),
      )
      .on("character", JSON.stringify({ say: "Listo.", do: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Gracias"),
    );
    expect(r.goal).toBe("succeeded");
    expect(r.state.outcome).toBe("succeeded");
  });

  it("survives a orchestrator reply that is not JSON at all", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", "I'm not sure what to do here.")
      .on("character", JSON.stringify({ say: "¿Perdón?", do: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Hola"),
    );
    expect(r.goal).toBe("open");
    expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("¿Perdón?");
  });

  it("advances the turn counter", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Sí.", do: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Hola"),
    );
    expect(r.state.turn).toBe(1);
  });
});

describe("difficulty steering", () => {
  /**
   * Ports whose gloss knows NOTHING, so every content word reads as unknown.
   */
  function hardPorts(llm: FakeLlm): ScenePorts {
    let n = 0;
    return {
      llm,
      gloss: new FakeGloss({}, {}, 0.8) as unknown as ScenePorts["gloss"],
      now: () => 1000,
      id: () => `line-${++n}`,
    };
  }

  it(
    "asks for a simpler line when one " + "lands over the learner's head",
    async () => {
      const hard = JSON.stringify({
        say: "Deberá abonar el excedente de equipaje.",
        do: "",
      });
      const easy = JSON.stringify({ say: "Cuesta más.", do: "" });
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", hard, easy);

      const st = scene([persona("agent", "L")]);
      const r = await resolveTurn({
        state: st,
        act: { mode: "speech", text: "Hola" },
        settings,
        // The simpler line is two content words — below MIN_WORDS_TO_JUDGE, so
        // it is not judged at all and is kept.
        ports: hardPorts(llm),
      });
      expect(llm.labels()).toContain("character:agent:simplify");
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
        "Cuesta más.",
      );
    },
  );

  it("keeps the original when the 'simpler' line is no easier", async () => {
    // A wasted round trip is not a reason to discard a line that at least
    // said what the character meant.
    const hard = JSON.stringify({
      say: "Deberá abonar el excedente de equipaje.",
      do: "",
    });
    const alsoHard = JSON.stringify({
      say: "Tendrá que abonar el excedente igualmente.",
      do: "",
    });
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", hard, alsoHard);
    const r = await resolveTurn({
      state: scene([persona("agent", "L")]),
      act: { mode: "speech", text: "Hola" },
      settings,
      ports: hardPorts(llm),
    });
    expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
      "Deberá abonar el excedente de equipaje.",
    );
  });

  it(
    "returns the gloss for every line, " + "so nothing downstream asks twice",
    async () => {
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Su pasaporte.", do: "" }));
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Quiero facturar"),
      );
      const agentLine = r.beats.find((b) => b.speaker === "agent")!;
      expect(r.glossed[agentLine.id].map((w) => w.word)).toEqual([
        "Su",
        "pasaporte",
      ]);
      // The learner's own speech is glossed too — that is what turns "they
      // typed something" into "they produced `facturar`".
      expect(r.glossed[r.beats[0].id].map((w) => w.word)).toEqual([
        "Quiero",
        "facturar",
      ]);
    },
  );

  it(
    "does not gloss a non-verbal action " + "as target-language production",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: [], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      const r = await resolveTurn(
        input(
          llm,
          scene([persona("agent", "L")]),
          "hand over the passport",
          "action",
        ),
      );
      expect(r.glossed[r.beats[0].id]).toEqual([]);
    },
  );

  it(
    "survives a gloss outage — a scene " + "must not stop for a missing label",
    async () => {
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      let n = 0;
      const r = await resolveTurn({
        state: scene([persona("agent", "L")]),
        act: { mode: "speech", text: "Hola" },
        settings,
        ports: {
          llm,
          gloss: { line: () => Promise.reject(new Error("502")) },
          now: () => 0,
          id: () => `l-${++n}`,
        },
      });
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("Sí.");
    },
  );
});

describe("character isolation through a real turn", () => {
  it("does not show one character what a private line said", async () => {
    // beat.ts only ever delivers on the scene channel, so this asserts the
    // seam holds when cast.ts is driven by the loop rather than directly.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["b"], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "Hola.", do: "" }));
    const st = scene([persona("a", "A"), persona("b", "B")]);
    const r = await resolveTurn(input(llm, st, "mi pasaporte está vencido"));
    // Everyone present heard it — it was said out loud to the room.
    expect(r.state.cast.channels.a.some((l) => l.say.includes("vencido"))).toBe(
      true,
    );
    expect(llm.promptsFor("character:b").join()).toContain("vencido");
  });
});

describe("someone arrives mid-scene", () => {
  const arrival = {
    id: "sofia",
    name: "Sofía",
    role: "supervisor",
    voice: "calm",
    knows: "nothing about you yet",
    wants: "to close up",
  };

  it("gives a narrated newcomer a voice", async () => {
    // The bug: only the cast has a persona and a channel, so a person the
    // orchestrator merely described arriving could act for the rest of the
    // scene and never say a word. Reported from a real session — "a new
    // character was added to my scene, but she never managed to speak".
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "A supervisor comes out from the back.",
          speakers: ["sofia"],
          enter: [arrival],
          goal: "open",
        }),
      )
      .on(
        "character:sofia",
        JSON.stringify({ say: "¿Qué pasa aquí?", gesture: "" }),
      )
      .on("character", JSON.stringify({ say: "Un momento.", gesture: "" }));
    // Two NPCs, so the turn takes the orchestrator-first path and the newcomer
    // can speak on the very turn they walk in.
    const st = scene([persona("agent", "Lucía"), persona("clerk", "Ana")]);
    const r = await resolveTurn(input(llm, st, "¿Hay alguien más?"));

    expect(r.beats.find((b) => b.speaker === "sofia")?.say).toBe(
      "¿Qué pasa aquí?",
    );
    expect(r.state.brief.cast.map((c) => c.id)).toContain("sofia");
    expect(r.state.cast.channels.sofia).toBeDefined();
  });

  it("does not tell them what they were not there for", async () => {
    // They walked in just now. Their channel starts empty, and the earlier
    // conversation is not theirs to have heard.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "She steps out.",
          speakers: ["sofia"],
          enter: [arrival],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "¿Sí?", gesture: "" }));
    let st = scene([persona("agent", "Lucía"), persona("clerk", "Ana")]);
    st = {
      ...st,
      transcript: [
        {
          id: "old",
          speaker: "agent",
          say: "Su pasaporte está vencido.",
          did: "",
          atMs: 1,
        },
      ],
    };
    await resolveTurn(input(llm, st, "¿Y ahora?"));
    const prompts = llm.promptsFor("character:sofia");
    // Asserted first, or the test passes for the wrong reason: a newcomer who
    // was never spawned at all has no prompt to leak anything.
    expect(prompts).toHaveLength(1);
    expect(prompts.join()).not.toContain("vencido");
  });

  it("will not let an unknown id speak without a sheet", async () => {
    // `enter` is the way in, precisely because it comes with a persona. A bare
    // name in `speakers` would spawn a character with nothing to be.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["ghost"], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "Hola.", gesture: "" }));
    const st = scene([persona("agent", "Lucía"), persona("clerk", "Ana")]);
    const r = await resolveTurn(input(llm, st, "¿Hola?"));
    expect(r.beats.some((b) => b.speaker === "ghost")).toBe(false);
    expect(llm.labels()).not.toContain("character:ghost");
  });

  it("does not reset someone already in the scene", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "",
          speakers: ["agent"],
          enter: [{ ...arrival, id: "agent", name: "Impostor" }],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
    const st = scene([persona("agent", "Lucía"), persona("clerk", "Ana")]);
    const r = await resolveTurn(input(llm, st, "Hola"));
    expect(r.state.brief.cast.filter((c) => c.id === "agent")).toHaveLength(1);
    expect(r.state.cast.personas.agent.name).toBe("Lucía");
  });
});

describe("the words a character is nudged toward", () => {
  const wordy = (
    turn: number,
    lexicon: string[],
    surfaced: Record<string, "npc" | "player"> = {},
  ) => {
    const st = scene([persona("agent", "Lucía")]);
    return { ...st, turn, coverage: { lexicon, surfaced } };
  };

  it("keeps nudging after the planned beats have run out", async () => {
    // The scene outlives its plan on any real run — the planner writes a
    // handful of beats and a five-minute scene plays many more. Reading
    // `beats[turn].pull` directly, a character was handed nothing at all from
    // that point on, which is most of a scene, and the count sat at 0/6.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
    await resolveTurn(input(llm, wordy(9, ["maleta", "factura"]), "Hola"));
    const prompt = llm.promptsFor("character:agent").join();
    expect(prompt).toContain("maleta");
    expect(prompt).toContain("factura");
  });

  it("stops nudging toward a word that has already surfaced", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
    await resolveTurn(
      input(llm, wordy(0, ["maleta", "factura"], { maleta: "npc" }), "Hola"),
    );
    const prompt = llm.promptsFor("character:agent").join();
    expect(prompt).toContain("factura");
    expect(prompt.split("<vocabulary>")[1] ?? "").not.toContain("maleta");
  });
});

describe("diagnostics", () => {
  it(
    "records what happened inside each character call, " + "without any text",
    async () => {
      // A stored transcript cannot say WHY a line carried no words — the model
      // declined them, or the gate rewrote a line that had them. This can.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
      const st = scene([persona("agent", "Lucía")]);
      const r = await resolveTurn(
        input(
          llm,
          { ...st, coverage: { lexicon: ["maleta", "vuelo"], surfaced: {} } },
          "Hola",
        ),
      );
      expect(r.diagnostics).toHaveLength(1);
      const d = r.diagnostics[0];
      expect(d.speaker).toBe("agent");
      expect(d.offered).toBe(2);
      expect(d.faults).toEqual([]);
      expect(d.retried).toBe(false);
      expect(d.tooHard).toBe(false);
      expect(Object.keys(d).sort()).toEqual([
        "faults",
        "hits",
        "model",
        "offered",
        "provider",
        "retried",
        "simplified",
        "speaker",
        "tooHard",
      ]);
      expect(d.provider).toBe("fake");
    },
  );

  it("records what the prompt cache did, when the provider said", async () => {
    // Zero on every call is the signature of a marker below the model's
    // minimum prefix — every Haiku 4.5 call, unseen, until this existed.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
    const withUsage: typeof llm.complete = async (req) => ({
      ...(await FakeLlm.prototype.complete.call(llm, req)),
      usage: {
        inputTokens: 400,
        outputTokens: 30,
        cacheReadTokens: 1300,
        cacheWriteTokens: 0,
      },
    });
    const st = scene([persona("agent", "Lucía")]);
    const r = await resolveTurn({
      ...input(llm, st, "Hola"),
      ports: { ...ports(llm), llm: { complete: withUsage } },
    });
    expect(r.diagnostics[0].cacheRead).toBe(1300);
    expect(r.diagnostics[0].cacheWrite).toBe(0);
  });

  it("notes the faults and whether the retry won", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "Sí.", gesture: "Lucía looks up" }),
        JSON.stringify({ say: "Sí.", gesture: "looks up" }),
      );
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    expect(r.diagnostics[0].faults).toContain("named_actor");
    expect(r.diagnostics[0].retried).toBe(true);
  });
});

describe("where people are", () => {
  // The superintendent kept answering from the lobby after the learner had
  // climbed to the third floor. Nothing tracked where anyone was: every line
  // reached every character, and any character could answer any turn.
  const two = () =>
    scene([persona("jorge", "Jorge"), persona("mariana", "Mariana")]);

  it("delivers a line only to whoever is with the learner", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["jorge"], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
    const st = { ...two(), present: ["jorge"] };
    const r = await resolveTurn(input(llm, st, "el tubo se rompió"));
    expect(
      r.state.cast.channels.jorge.some((l) => l.say.includes("rompió")),
    ).toBe(true);
    expect(
      r.state.cast.channels.mariana.some((l) => l.say.includes("rompió")),
    ).toBe(false);
    expect(r.beats[0].heardBy).toEqual([PLAYER, "jorge"]);
  });

  it(
    "will not let someone who is elsewhere speak, whatever the orchestrator " +
      "said",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({
            narration: "You climb to the third floor.",
            speakers: ["jorge"],
            present: [],
            goal: "open",
          }),
        )
        .on("character", JSON.stringify({ say: "¡Espera!", gesture: "" }));
      const st = two();
      const r = await resolveTurn(input(llm, st, "voy arriba", "action"));
      expect(r.beats.some((b) => b.speaker === "jorge")).toBe(false);
      expect(r.state.present).toEqual([]);
      expect(llm.labels()).not.toContain("character:jorge");
    },
  );

  it("does not conscript a default responder from another floor", async () => {
    // Alone on the third floor, the learner says something. Nobody is there.
    const llm = new FakeLlm().on(
      "orchestrator",
      JSON.stringify({
        narration: "Your voice echoes in the stairwell.",
        speakers: [],
        goal: "open",
      }),
    );
    const st = { ...two(), present: [] as string[] };
    const r = await resolveTurn(input(llm, st, "¿Hola?"));
    expect(
      r.beats.filter((b) => b.speaker !== PLAYER && b.speaker !== NARRATOR),
    ).toEqual([]);
  });

  it("brings someone along when the orchestrator says so", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "Jorge follows you up.",
          speakers: ["jorge"],
          present: ["jorge"],
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "Mira.", gesture: "" }));
    const st = { ...two(), present: ["jorge", "mariana"] };
    const r = await resolveTurn(input(llm, st, "subo", "action"));
    expect(r.state.present).toEqual(["jorge"]);
    expect(r.beats.some((b) => b.speaker === "jorge")).toBe(true);
    // The narration reached Jorge and not Mariana, who stayed.
    const narration = r.beats.find((b) => b.speaker === NARRATOR)!;
    expect(narration.heardBy).toEqual([PLAYER, "jorge"]);
  });

  it(
    "leaves presence alone when the " + "orchestrator does not mention it",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: ["jorge"], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
      const st = { ...two(), present: ["jorge"] };
      const r = await resolveTurn(input(llm, st, "hola"));
      expect(r.state.present).toEqual(["jorge"]);
    },
  );

  it(
    "takes the one-hop path when one person is HERE, however many are in " +
      "the cast",
    () => {
      const st = { ...two(), present: ["jorge"] };
      expect(
        planTurnCalls(st, { mode: "speech", text: "hola" }).stages[0].kind,
      ).toBe("orchestrator+character");
    },
  );

  it(
    "tells the orchestrator who is with " + "the learner and who is elsewhere",
    async () => {
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
      await resolveTurn(input(llm, { ...two(), present: ["jorge"] }, "hola"));
      const prompt = llm.promptsFor("orchestrator").join();
      expect(prompt).toMatch(/With the player right now: Jorge \(jorge\)/);
      expect(prompt).toMatch(/Elsewhere: Mariana \(mariana\)/);
    },
  );
});

describe("what someone did while they were away", () => {
  const two = () =>
    scene([persona("jorge", "Jorge"), persona("mariana", "Mariana")]);

  it("reaches the returning character and nobody else", async () => {
    // Jorge went to the basement; now he is back. Without this he had simply
    // been paused, and played his return as though no time had passed.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "Jorge comes back up the stairs.",
          speakers: ["jorge"],
          present: ["jorge"],
          meanwhile: {
            jorge: "Jorge checked the basement and found the main valve shut.",
          },
          goal: "open",
        }),
      )
      .on(
        "character",
        JSON.stringify({ say: "Ya cerré la llave.", gesture: "" }),
      );
    const st = { ...two(), present: [] as string[] };
    const r = await resolveTurn(input(llm, st, "espero", "action"));

    const note = r.beats.find((b) => b.did.includes("found the main valve"))!;
    expect(note.speaker).toBe(NARRATOR);
    expect(note.heardBy).toEqual(["jorge"]);
    expect(r.state.cast.channels.jorge.some((l) => l.id === note.id)).toBe(
      true,
    );
    expect(r.state.cast.channels[PLAYER].some((l) => l.id === note.id)).toBe(
      false,
    );
    expect(r.state.cast.channels.mariana.some((l) => l.id === note.id)).toBe(
      false,
    );
    // And Jorge's spawn read it, turned around to his own perspective.
    expect(llm.promptsFor("character:jorge").join()).toMatch(
      /You checked the basement/,
    );
  });

  it(
    "is delivered before the character speaks, " + "so they can act on it",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({
            narration: "",
            speakers: ["jorge"],
            present: ["jorge"],
            meanwhile: { jorge: "Jorge called the plumber." },
            goal: "open",
          }),
        )
        .on("character", JSON.stringify({ say: "Ya viene.", gesture: "" }));
      const r = await resolveTurn(
        input(llm, { ...two(), present: [] as string[] }, "¿y?"),
      );
      const ids = r.beats.map((b) => b.id);
      const note = r.beats.find((b) => b.did.includes("plumber"))!;
      const line = r.beats.find((b) => b.speaker === "jorge")!;
      expect(ids.indexOf(note.id)).toBeLessThan(ids.indexOf(line.id));
    },
  );

  it("is ignored for someone who never left, or who is not back", async () => {
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "",
          speakers: ["jorge"],
          present: ["jorge"],
          meanwhile: {
            jorge: "Jorge did something.",
            mariana: "Mariana did something.",
          },
          goal: "open",
        }),
      )
      .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
    // Jorge was here all along; Mariana is still elsewhere.
    const r = await resolveTurn(
      input(llm, { ...two(), present: ["jorge"] }, "hola"),
    );
    expect(r.beats.some((b) => b.did.includes("did something"))).toBe(false);
  });
});

describe("the focus word through a turn", () => {
  it(
    "reaches the character the orchestrator picked it for, and the " +
      "diagnostic",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({
            narration: "",
            speakers: ["a"],
            focus: { a: "maleta" },
            goal: "open",
          }),
        )
        .on("character", JSON.stringify({ say: "¿Y su maleta?", gesture: "" }));
      const st = scene([persona("a", "A"), persona("b", "B")]);
      const r = await resolveTurn(input(llm, st, "hola"));
      expect(llm.promptsFor("character:a").join()).toMatch(
        /The one this moment calls for: maleta/,
      );
      expect(r.diagnostics.find((d) => d.speaker === "a")?.focus).toBe(
        "maleta",
      );
    },
  );

  it(
    "tells the orchestrator who spoke " + "last and whether they asked",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: ["a"], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
      let st = scene([persona("a", "A"), persona("b", "B")]);
      st = {
        ...st,
        transcript: [
          { id: "q", speaker: "b", say: "¿La llave de qué?", did: "", atMs: 1 },
        ],
      };
      await resolveTurn(input(llm, st, "la del sótano"));
      expect(llm.promptsFor("orchestrator").join()).toMatch(
        /Last to speak to the player: B \(b\) — who asked them something/,
      );
    },
  );
});

describe("a gloss outage keeps its reason", () => {
  it(
    "carries the fault, " + "not a boolean — the cause is the informative part",
    async () => {
      // This path used to reduce the failure to `failed: true`, so the learner
      // was told "word tracking is unavailable" (which they could already see)
      // and never which of out-of-credit, rejected key or provider outage it
      // was. That is the same reason-destroying shape planScene had.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      const boom = new ApiError(
        502,
        "HTTP 502",
        "https://x.test/v2/gloss",
        "out of credit",
        "cloud.ai",
        "ai_credit_exhausted",
      );
      let n = 0;
      const r = await resolveTurn({
        state: scene([persona("agent", "L")]),
        act: { mode: "speech", text: "Hola" },
        settings,
        ports: {
          llm,
          gloss: { line: () => Promise.reject(boom) },
          now: () => 0,
          id: () => `l-${++n}`,
        },
      });
      expect(r.glossFault).not.toBeNull();
      // The cause the cloud named, not this layer's description of it.
      expect(r.glossFault?.chain().map((f) => f.code)).toContain(
        "ai_credit_exhausted",
      );
      // And the beat still happened.
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("Sí.");
    },
  );

  it("is null when every lookup worked", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Hola"),
    );
    expect(r.glossFault).toBeNull();
  });
});

describe("a language without spaces", () => {
  it("lets the server segment, and counts what it finds", async () => {
    // Splitting Japanese on non-letters sent whole clauses, each of them
    // `untokenized`: no labels and a word counter stuck at 0.
    const gloss = new FakeGloss({ パスポート: "パスポート" }, {}, 0.8);
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
      )
      .on(
        "character",
        JSON.stringify({
          say: "すみません、パスポートを見せてください。",
          do: "",
        }),
      );
    const base = scene([persona("agent", "ゆき")]);
    const state: SceneState = {
      ...base,
      lang: "ja",
      coverage: { lexicon: ["パスポート"], surfaced: {} },
    };
    let n = 0;
    const r = await resolveTurn({
      state,
      act: { mode: "speech", text: "こんにちは" },
      settings: { ...settings, targetLangName: "Japanese" },
      ports: {
        llm,
        gloss: gloss as unknown as ScenePorts["gloss"],
        now: () => 1000,
        id: () => `line-${++n}`,
      },
    });
    expect(gloss.requests.length).toBeGreaterThan(0);
    expect(gloss.requests.every((q) => q.words === undefined)).toBe(true);
    const said = r.beats.find((b) => b.speaker === "agent");
    expect(r.glossed[said?.id ?? ""]?.map((w) => w.lemma)).toContain(
      "パスポート",
    );
  });
});

describe("a turn always produces a beat, or says why not", () => {
  it(
    "does not let the fast path answer " + "from a room the speaker left",
    async () => {
      // The orchestrator moves the learner upstairs, alone. The character's
      // line was written in parallel, before anyone knew — and used to be
      // emitted anyway.
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({
            narration: "You climb to the third floor.",
            speakers: [],
            present: [],
            goal: "open",
          }),
        )
        .on("character", JSON.stringify({ say: "¡Espera!", do: "" }));
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "Lucía")]), "Voy arriba"),
      );
      expect(r.beats.find((b) => b.speaker === "agent")).toBeUndefined();
      expect(r.beats.some((b) => b.speaker === NARRATOR)).toBe(true);
      expect(r.diagnostics).toHaveLength(0);
    },
  );

  it("survives an optional retry failing", async () => {
    // The shape retry is optional: a 429 on it must not cost the line that
    // was already written.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Lucía: ¿Su pasaporte?", do: "" }))
      .failWhen(
        (r) => (r.label ?? "").endsWith(":retry"),
        new ApiError(429, "rate limited"),
      );
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    expect(llm.labels().some((l) => l.endsWith(":retry"))).toBe(true);
    expect(r.beats.find((b) => b.speaker === "agent")?.say).toContain(
      "pasaporte",
    );
  });

  it("never shows a reply the token budget cut off as JSON", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", '{"say": "Hola, ¿qué tal? Bienvenido a la ofi');
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    const said = r.beats.find((b) => b.speaker === "agent")?.say ?? "";
    expect(said).toBe("Hola, ¿qué tal?");
    expect(said).not.toContain("{");
  });

  it(
    "asks the default responder when " + "the named speaker had nothing",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
        )
        .on(
          "character",
          JSON.stringify({ reply: "wrong key" }),
          JSON.stringify({ say: "¿Sí?", do: "" }),
        );
      const r = await resolveTurn(
        input(
          llm,
          scene([persona("agent", "Lucía"), persona("b", "Ana")]),
          "Hola",
        ),
      );
      expect(r.beats.filter((b) => b.speaker !== PLAYER)).toHaveLength(1);
    },
  );
});
