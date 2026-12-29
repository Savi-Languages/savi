// The turn loop, played end to end against a scripted model. No network.
import {
  orchestratorOk,
  input,
  scene,
  persona,
  settings,
  ports,
} from "./beat.testFixtures";
import { describe, expect, it } from "vitest";
import { resolveTurn } from "./beat";
import { planTurnCalls, sequentialHops } from "./latency";
import { FakeLlm } from "./testing/fakeLlm";
import type { TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";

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
