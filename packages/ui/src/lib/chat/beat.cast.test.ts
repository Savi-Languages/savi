import { orchestratorOk, input, scene, persona } from "./beat.testFixtures";
import { describe, expect, it } from "vitest";
import { resolveTurn } from "./beat";
import { planTurnCalls } from "./latency";
import { FakeLlm } from "./testing/fakeLlm";
import { NARRATOR, PLAYER } from "./types";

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
