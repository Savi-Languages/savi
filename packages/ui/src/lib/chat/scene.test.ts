import {
  brief,
  plannerInput,
  ports,
  orchestratorOpen,
  settings,
  pool,
} from "./scene.testFixtures";
import { describe, expect, it } from "vitest";
import {
  applyTurn,
  continueScene,
  replanReason,
  recentTranscript,
  sceneFrom,
  steer,
} from "./scene";
import { FakeLlm } from "./testing/fakeLlm";
import type { SceneBrief, SceneState } from "./types";

describe("applyTurn", () => {
  it("credits the learner for producing a planned word", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOpen)
      .on("character", JSON.stringify({ say: "Sí.", do: "" }));
    const state = sceneFrom(brief, "es", ports(llm));
    const r = await applyTurn(
      state,
      { mode: "speech", text: "Tengo una maleta" },
      settings,
      ports(llm, { maleta: "maleta" }),
    );
    expect(r.state.coverage.surfaced.maleta).toBe("player");
  });

  it("credits an NPC use as npc, not player", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOpen)
      .on("character", JSON.stringify({ say: "¿Y su maleta?", do: "" }));
    const state = sceneFrom(brief, "es", ports(llm));
    const r = await applyTurn(
      state,
      { mode: "speech", text: "Hola" },
      settings,
      ports(llm),
    );
    expect(r.state.coverage.surfaced.maleta).toBe("npc");
  });

  it(
    "never ends the scene itself — an exhausted register asks for fresh " +
      "words",
    async () => {
      // The only word in the lexicon lands. That used to be the scene's ending;
      // now it is one of the two reasons to re-plan and keep going. The goal
      // is still open, so the planner will be asked for words, not a new goal.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOpen)
        .on("character", JSON.stringify({ say: "¿Y su maleta?", do: "" }));
      const state = sceneFrom(brief, "es", ports(llm));
      const r = await applyTurn(
        state,
        { mode: "speech", text: "Hola" },
        settings,
        ports(llm),
      );
      expect(r.replan).toBe("words");
    },
  );

  it("does not END on a resolved goal — it asks for a new one", async () => {
    // Won or lost, a resolved goal used to end the scene, which meant a scene
    // could finish owing eleven of its fifteen words. Then it meant "extend if
    // words are owed". Nothing is owed now: it means the scene needs a goal.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({
          narration: "She closes the desk.",
          speakers: [],
          goal: "failed",
        }),
      )
      .on("character", JSON.stringify({ say: "No.", do: "" }));
    const state = sceneFrom(
      { ...brief, targets: ["nunca"], beats: [] },
      "es",
      ports(llm),
    );
    const r = await applyTurn(
      state,
      { mode: "speech", text: "Por favor" },
      settings,
      ports(llm),
    );
    expect(r.replan).toBe("goal");
  });
});

describe("replanReason", () => {
  const at = (
    outcome: SceneState["outcome"],
    lexicon: string[],
    surfaced: Record<string, "npc" | "player">,
  ) => ({ outcome, coverage: { lexicon, surfaced } }) as SceneState;

  it("is `goal` when the goal resolved, whatever the words are doing", () => {
    expect(replanReason(at("succeeded", ["a", "b"], { a: "player" }))).toBe(
      "goal",
    );
    expect(replanReason(at("failed", ["a", "b"], {}))).toBe("goal");
    expect(replanReason(at("succeeded", ["a"], { a: "player" }))).toBe("goal");
  });

  it(
    "is `words` when the register is " + "used up and the goal is still open",
    () => {
      expect(
        replanReason(at(null, ["a", "b"], { a: "player", b: "npc" })),
      ).toBe("words");
    },
  );

  it("is null while there is a goal and words to offer", () => {
    expect(replanReason(at(null, ["a", "b"], { a: "player" }))).toBeNull();
  });

  it(
    "is null for a scene that never had " +
      "a register — nothing to run out of",
    () => {
      expect(replanReason(at(null, [], {}))).toBeNull();
    },
  );

  it("never fires for running long — there is no turn ceiling", () => {
    // There was a hint at turn 20 telling the orchestrator to look for an
    // ending. With the loop re-planning to keep going, a orchestrator winding
    // down while the loop spins up a fresh goal is a scene fighting itself.
    // Gone.
    const state = { ...at(null, ["a"], {}), turn: 99 };
    expect(replanReason(state)).toBeNull();
  });
});

describe("steer", () => {
  it("offers the outstanding planned words", () => {
    const state = sceneFrom(brief, "es", ports(new FakeLlm()));
    expect(steer(state)).toEqual(["maleta"]);
  });
});

describe("continueScene", () => {
  const second: SceneBrief = {
    ...brief,
    title: "At the gate",
    goal: "Board before the doors close.",
    opening: "The gate is already boarding.",
    beats: [{ intent: "The agent scans your pass", pull: ["puerta"] }],
    targets: ["puerta"],
  };

  it(
    "keeps the same scene, " + "transcript and clock, with a new goal",
    async () => {
      const llm = new FakeLlm().on("planner", JSON.stringify(second));
      const p = ports(llm);
      const first = sceneFrom(brief, "es", p);
      const next = (await continueScene(first, plannerInput, p))!;

      expect(next.id).toBe(first.id);
      expect(next.startedAtMs).toBe(first.startedAtMs);
      expect(next.brief.goal).toBe("Board before the doors close.");
      expect(next.outcome).toBeNull();
      // The evening continues: nothing already said is thrown away.
      expect(next.transcript.length).toBeGreaterThan(first.transcript.length);
      expect(next.transcript[0].did).toContain("You reach the counter");
    },
  );

  it(
    "tells the planner what has already been used, " +
      "so it reaches elsewhere",
    async () => {
      const llm = new FakeLlm().on("planner", JSON.stringify(second));
      const p = ports(llm);
      const first = sceneFrom(brief, "es", p);
      await continueScene(
        {
          ...first,
          coverage: { lexicon: ["maleta"], surfaced: { maleta: "player" } },
        },
        plannerInput,
        p,
      );
      expect(llm.promptsFor("planner").join()).toMatch(
        /prefer other words: maleta/,
      );
    },
  );

  it("does not wipe a returning character's memory", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(second));
    const p = ports(llm);
    const first = sceneFrom(brief, "es", p);
    const next = (await continueScene(first, plannerInput, p))!;
    expect(next.cast.channels.agent.length).toBeGreaterThan(0);
  });

  it(
    "re-bases the plan so the new " + "brief's beats are actually read",
    async () => {
      // `turn` deliberately keeps climbing — the scene HAS run this long, and
      // the soft ceiling must still know it — while the new brief's beats start
      // at zero. Without the offset, an extension's beats[0] was looked up at
      // beats[12]: every turn of the extension ran with no intent and no word
      // plan at all, which is what a scene reads like when it drifts.
      const llm = new FakeLlm().on("planner", JSON.stringify(second));
      const p = ports(llm);
      const first = { ...sceneFrom(brief, "es", p), turn: 12 };
      const next = (await continueScene(first, plannerInput, p))!;

      expect(next.turn).toBe(12);
      expect(next.planFrom).toBe(12);
      // Read the way beat.ts reads it: index zero of the NEW plan.
      expect(
        next.brief.beats[next.turn - (next.planFrom ?? 0)].intent,
      ).toContain("scans your pass");
    },
  );

  it("says why when the continuation cannot be planned", async () => {
    const llm = new FakeLlm().on("planner", "nope");
    const p = ports(llm);
    await expect(
      continueScene(sceneFrom(brief, "es", p), plannerInput, p),
    ).rejects.toMatchObject({
      component: "chat.planner",
      code: "brief_unparsable",
    });
  });
});

describe("recentTranscript", () => {
  it("renders the tail for a continuation prompt", () => {
    const state = sceneFrom(brief, "es", ports(new FakeLlm()));
    expect(recentTranscript(state)).toContain("You reach the counter");
  });
});

describe("a words-only re-plan", () => {
  const second: SceneBrief = {
    ...brief,
    title: "Somewhere else",
    goal: "A goal the planner was told not to write.",
    opening: "Fresh beats.",
    beats: [{ intent: "The agent checks the tag", pull: ["etiqueta"] }],
    targets: ["etiqueta"],
    lexicon: ["etiqueta", "cinta"],
  };

  it(
    "keeps the goal and the title, " + "in code, whatever the planner wrote",
    async () => {
      // Swapping the header out from under a learner who is mid-errand is the
      // one thing worse than an empty register. The prompt asks the planner to
      // send the goal back unchanged; this is what happens when it does not.
      const llm = new FakeLlm().on("planner", JSON.stringify(second));
      const p = ports(llm);
      const first = sceneFrom(brief, "es", p);
      const wider = {
        ...plannerInput,
        pool: [
          ...pool,
          {
            lemma: "etiqueta",
            gloss: "tag",
            direction: "comprehension" as const,
          },
        ],
      };
      const next = (await continueScene(first, wider, p, "words"))!;
      expect(next.brief.goal).toBe(brief.goal);
      expect(next.brief.title).toBe(brief.title);
      // …but the words and beats are the fresh ones.
      expect(next.brief.beats[0].intent).toContain("checks the tag");
      expect(next.coverage.lexicon).toContain("etiqueta");
    },
  );

  it("tells the planner the goal is unchanged", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(second));
    const p = ports(llm);
    await continueScene(sceneFrom(brief, "es", p), plannerInput, p, "words");
    expect(llm.promptsFor("planner").join()).toMatch(/goal is UNCHANGED/);
  });

  it("asks for a NEW goal when the old one resolved", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(second));
    const p = ports(llm);
    const next = (await continueScene(
      sceneFrom(brief, "es", p),
      plannerInput,
      p,
      "goal",
    ))!;
    expect(next.brief.goal).toBe(second.goal);
    expect(llm.promptsFor("planner").join()).toMatch(/a NEW goal/);
  });
});

describe("diagnostics with hits", () => {
  it("names the lexicon lemmas each line carried", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOpen)
      .on("character", JSON.stringify({ say: "¿Y su maleta?", do: "" }));
    const state = sceneFrom(brief, "es", ports(llm));
    const r = await applyTurn(
      state,
      { mode: "speech", text: "Hola" },
      settings,
      ports(llm),
    );
    expect(r.diagnostics[0].hits).toEqual(["maleta"]);
  });
});
