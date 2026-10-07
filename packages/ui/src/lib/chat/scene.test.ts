import { describe, expect, it } from "vitest";
import type { ScenePorts } from "./beat";
import {
  applyTurn,
  continueScene,
  planScene,
  replanReason,
  recentTranscript,
  sceneFrom,
  steer,
} from "./scene";
import { FakeGloss, FakeLlm } from "./testing/fakeLlm";
import type { SceneBrief, SceneState, TargetWord } from "./types";
import { NARRATOR, PLAYER } from "./types";

const brief: SceneBrief = {
  title: "Check-in",
  setting: "An airline counter.",
  goal: "Check the suitcase through.",
  opening: "You reach the counter. The agent looks up.",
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
  beats: [{ intent: "She asks for your passport", pull: ["maleta"] }],
  targets: ["maleta"],
  lexicon: [],
};

const pool: TargetWord[] = [
  { lemma: "maleta", gloss: "suitcase", direction: "comprehension" },
];
const plannerInput = {
  targetLangName: "Spanish",
  narrationLangName: "English",
  pool,
};
const settings = {
  targetLangName: "Spanish",
  narrationLangName: "English",
  glossLang: "en",
};

function ports(llm: FakeLlm, lemmas: Record<string, string> = {}): ScenePorts {
  let n = 0;
  return {
    llm,
    gloss: new FakeGloss(lemmas, {}, 0) as unknown as ScenePorts["gloss"],
    now: () => 5000,
    id: () => `id-${++n}`,
  };
}

const orchestratorOpen = JSON.stringify({
  narration: "",
  speakers: [],
  goal: "open",
});

describe("planScene", () => {
  it("builds a scene and opens it with a orchestrator beat", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.title).toBe("Check-in");
    expect(state.transcript).toHaveLength(1);
    expect(state.transcript[0].speaker).toBe(NARRATOR);
    expect(state.transcript[0].did).toContain("You reach the counter");
    // Every character starts having witnessed the opening.
    expect(state.cast.channels.agent).toHaveLength(1);
    expect(state.cast.channels[PLAYER]).toHaveLength(1);
  });

  it("retries once on an unusable brief, then gives up", async () => {
    const llm = new FakeLlm().on("planner", "not json", JSON.stringify(brief));
    expect(await planScene(plannerInput, ports(llm), "es")).not.toBeNull();
    expect(llm.labels().filter((l) => l === "planner")).toHaveLength(2);

    // Giving up now says WHY — it used to return null and the reason died.
    const hopeless = new FakeLlm().on("planner", "nope");
    await expect(
      planScene(plannerInput, ports(hopeless), "es"),
    ).rejects.toMatchObject({
      code: "brief_unparsable",
    });
  });

  it("starts coverage from the brief's targets and lexicon", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.coverage.lexicon).toEqual(["maleta"]);
    expect(state.coverage.surfaced).toEqual({});
  });
});

describe("the goal's budget", () => {
  const wordy = {
    ...brief,
    goal:
      "Get the building manager to understand that you smell gas and " +
      "need an evacuation or emergency technician NOW, not tomorrow, not " +
      "after a form, and certainly not after a phone call to somebody else " +
      "entirely.",
  };

  it(
    "retries once when the goal is a paragraph, " + "and keeps the shorter one",
    async () => {
      // It sits in the header above every line of the scene, so a four-clause
      // goal is three rows of chrome over every beat.
      const short = {
        ...brief,
        goal: "Get the manager to evacuate the building now.",
      };
      const llm = new FakeLlm().on(
        "planner",
        JSON.stringify(wordy),
        JSON.stringify(short),
      );
      const state = (await planScene(plannerInput, ports(llm), "es"))!;
      expect(state.brief.goal).toBe(
        "Get the manager to evacuate the building now.",
      );
      expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(1);
    },
  );

  it("drops the extra sentence when the retry does not help", async () => {
    const twoSentence = {
      ...brief,
      goal:
        "Get the manager to evacuate the building now. Do not accept a " +
        "form or a phone call to somebody else instead.",
    };
    const llm = new FakeLlm().on(
      "planner",
      JSON.stringify(twoSentence),
      JSON.stringify(twoSentence),
    );
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.goal).toBe(
      "Get the manager to evacuate the building now.",
    );
  });

  it(
    "leaves a single over-long sentence alone, because there is nowhere to " +
      "cut",
    async () => {
      // The honest limit. A spoken line gets three defences because it can be
      // cut at a sentence boundary; a goal that is ONE 36-word sentence has no
      // boundary, and hacking it off mid-clause would read worse than the
      // length does. The retry is the lever here, and the prompt behind it.
      const llm = new FakeLlm().on(
        "planner",
        JSON.stringify(wordy),
        JSON.stringify(wordy),
      );
      const state = (await planScene(plannerInput, ports(llm), "es"))!;
      expect(state.brief.goal).toBe(wordy.goal);
    },
  );

  it("spends no retry on a goal that already reads at a glance", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    await planScene(plannerInput, ports(llm), "es");
    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(0);
  });
});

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

describe("who is there at the opening", () => {
  it("delivers the opening only to those the planner put in the room", () => {
    const two: SceneBrief = {
      ...brief,
      cast: [
        {
          id: "jorge",
          name: "Jorge",
          role: "super",
          voice: "v",
          knows: "k",
          wants: "w",
        },
        {
          id: "mariana",
          name: "Mariana",
          role: "tenant",
          voice: "v",
          knows: "k",
          wants: "w",
        },
      ],
      present: ["jorge"],
    };
    const state = sceneFrom(two, "es", ports(new FakeLlm()));
    expect(state.present).toEqual(["jorge"]);
    expect(state.cast.channels.jorge).toHaveLength(1);
    expect(state.cast.channels.mariana).toHaveLength(0);
  });

  it("means everyone when the brief does not say", () => {
    const state = sceneFrom(brief, "es", ports(new FakeLlm()));
    expect(state.present).toEqual(["agent"]);
  });
});

describe("when a scene cannot be planned", () => {
  // The founder kept seeing "Couldn't build a scene just now — try again."
  // Four unrelated failures reached that one sentence, because planScene
  // returned `SceneState | null` and the reason died at the boundary.
  it(
    "says the planner's reply was not a usable scene, " + "and how many tries",
    async () => {
      const llm = new FakeLlm().on(
        "planner",
        "I'm sorry, I can't help with that",
      );
      await expect(
        planScene(plannerInput, ports(llm), "es"),
      ).rejects.toMatchObject({
        component: "chat.planner",
        code: "brief_unparsable",
        facts: { attempts: 2 },
      });
    },
  );

  it(
    "does not bury the provider's " + "own failure under a parse error",
    async () => {
      // An unscripted FakeLlm throws. That is a transport failure, and saying
      // "the planner's reply was not usable" about it would be a lie.
      const llm = new FakeLlm();
      await expect(
        planScene(plannerInput, ports(llm), "es"),
      ).rejects.toMatchObject({
        component: "chat.planner",
        code: "scene_unplannable",
      });
    },
  );

  it("keeps the whole chain, so the UI can show where it started", async () => {
    const llm = new FakeLlm();
    const f = await planScene(plannerInput, ports(llm), "es").catch((e) => e);
    expect(f.toText()).toContain("chat.planner/scene_unplannable");
    expect(f.detail).toBeTruthy();
  });
});

// ── A truncated brief is its own fault, with its own fix ─────────────────────
//
// Observed in a real session: `attempts=2 truncated=true replyChars=1622`, the
// JSON cut off mid-beat. 1622 characters is ~480 tokens against a 2500-token
// ceiling, so ~2000 tokens went to reasoning: `max_tokens` bounds thinking AND
// answer, and the planner is the largest answer in the feature. Two separate
// bugs sat in that one line of facts.

describe("planScene when the reply is cut off", () => {
  const cutOff = (text: string) => ({
    text,
    truncated: true,
    provider: "fake",
    model: "fake",
  });
  const halfBrief =
    '{"title":"Half a brief","setting":"x","goal":"y","opening":"z",' +
    '"cast":[{"id":"a","name":"A"}],"beats":[{"intent":"i","pull":["mal';

  it(
    "names running out of room, " + "not a reply that would not parse",
    async () => {
      // `brief_unparsable` sends a reader to the prompt. The fix here is a
      // token ceiling, and nothing about "not a usable scene" says so.
      const llm = { complete: async () => cutOff(halfBrief) };
      await expect(
        planScene(
          plannerInput,
          { ...ports(new FakeLlm()), llm } as ScenePorts,
          "es",
        ),
      ).rejects.toMatchObject({
        component: "chat.planner",
        code: "brief_truncated",
        facts: { truncated: true },
      });
    },
  );

  it("asks the second attempt for a SMALLER brief", async () => {
    // The retry used to send the identical request, so a ceiling that cut the
    // first reply cut the second one the same way: two expensive calls, one
    // answer, and `attempts=2` in the facts to show for it. A retry that
    // changes nothing is not a retry.
    const sent: string[] = [];
    const llm = {
      complete: async (req: { messages: { content: string }[] }) => {
        sent.push(req.messages.map((m) => m.content).join("\n"));
        return cutOff(halfBrief);
      },
    };
    await expect(
      planScene(
        plannerInput,
        { ...ports(new FakeLlm()), llm } as ScenePorts,
        "es",
      ),
    ).rejects.toMatchObject({ code: "brief_truncated" });
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toMatch(/ran out of room/i);
    expect(sent[1]).toMatch(/ran out of room/i);
  });

  it("takes the smaller brief when the second attempt fits", async () => {
    let call = 0;
    const llm = {
      complete: async () => {
        call += 1;
        return call === 1
          ? cutOff(halfBrief)
          : {
              text: JSON.stringify({
                title: "Smaller",
                setting: "a counter",
                goal: "ask for the thing",
                opening: "You are at the counter.",
                present: ["a"],
                cast: [
                  {
                    id: "a",
                    name: "A",
                    role: "clerk",
                    voice: "flat",
                    knows: "x",
                    wants: "y",
                  },
                ],
                beats: [{ intent: "the clerk looks up", pull: [] }],
                targets: [],
                lexicon: [],
              }),
              truncated: false,
              provider: "fake",
              model: "fake",
            };
      },
    };
    const scene = await planScene(
      plannerInput,
      { ...ports(new FakeLlm()), llm } as ScenePorts,
      "es",
    );
    expect(scene.brief.title).toBe("Smaller");
  });

  it(
    "carries the output token count, " + "so the next one diagnoses itself",
    async () => {
      // The whole point of the facts: "truncated" says it hit the ceiling and
      // `outputTokens` says how much of the ceiling the ANSWER got. A small
      // number against a large ceiling is reasoning eating the budget, and
      // there is no other way to tell that from a dashboard.
      const llm = {
        complete: async () => ({
          ...cutOff(halfBrief),
          usage: {
            inputTokens: 3200,
            outputTokens: 480,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        }),
      };
      await expect(
        planScene(
          plannerInput,
          { ...ports(new FakeLlm()), llm } as ScenePorts,
          "es",
        ),
      ).rejects.toMatchObject({ facts: { outputTokens: 480 } });
    },
  );
});
