import { describe, expect, it } from "vitest";
import type { ScenePorts } from "./beat";
import {
  applyTurn,
  continueScene,
  endingCheck,
  needsExtension,
  overrunning,
  planScene,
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
  cast: [{ id: "agent", name: "Lucía", role: "agent", voice: "brisk", knows: "k", wants: "w" }],
  beats: [{ intent: "She asks for your passport", pull: ["maleta"] }],
  targets: ["maleta"],
  lexicon: [],
};

const pool: TargetWord[] = [{ lemma: "maleta", gloss: "suitcase", direction: "comprehension" }];
const plannerInput = { targetLangName: "Spanish", narrationLangName: "English", pool };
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

const narratorOpen = JSON.stringify({ narration: "", speakers: [], goal: "open" });

describe("planScene", () => {
  it("builds a scene and opens it with a narrator beat", async () => {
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

    const hopeless = new FakeLlm().on("planner", "nope");
    expect(await planScene(plannerInput, ports(hopeless), "es")).toBeNull();
  });

  it("starts coverage from the brief's targets and lexicon", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.coverage.lexicon).toEqual(["maleta"]);
    expect(state.coverage.quota).toBe(1);
    expect(state.coverage.surfaced).toEqual({});
  });
});

describe("the goal's budget", () => {
  const wordy = {
    ...brief,
    goal: "Get the building manager to understand that you smell gas and need an evacuation or emergency technician NOW, not tomorrow, not after a form, and certainly not after a phone call to somebody else entirely.",
  };

  it("retries once when the goal is a paragraph, and keeps the shorter one", async () => {
    // It sits in the header above every line of the scene, so a four-clause
    // goal is three rows of chrome over every beat.
    const short = { ...brief, goal: "Get the manager to evacuate the building now." };
    const llm = new FakeLlm().on("planner", JSON.stringify(wordy), JSON.stringify(short));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.goal).toBe("Get the manager to evacuate the building now.");
    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(1);
  });

  it("drops the extra sentence when the retry does not help", async () => {
    const twoSentence = {
      ...brief,
      goal: "Get the manager to evacuate the building now. Do not accept a form or a phone call to somebody else instead.",
    };
    const llm = new FakeLlm().on("planner", JSON.stringify(twoSentence), JSON.stringify(twoSentence));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.goal).toBe("Get the manager to evacuate the building now.");
  });

  it("leaves a single over-long sentence alone, because there is nowhere to cut", async () => {
    // The honest limit. A spoken line gets three defences because it can be
    // cut at a sentence boundary; a goal that is ONE 36-word sentence has no
    // boundary, and hacking it off mid-clause would read worse than the
    // length does. The retry is the lever here, and the prompt behind it.
    const llm = new FakeLlm().on("planner", JSON.stringify(wordy), JSON.stringify(wordy));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.goal).toBe(wordy.goal);
  });

  it("spends no retry on a goal that already reads at a glance", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    await planScene(plannerInput, ports(llm), "es");
    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(0);
  });
});

describe("applyTurn", () => {
  it("credits the learner for producing a planned word", async () => {
    const llm = new FakeLlm()
      .on("narrator", narratorOpen)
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
      .on("narrator", narratorOpen)
      .on("character", JSON.stringify({ say: "¿Y su maleta?", do: "" }));
    const state = sceneFrom(brief, "es", ports(llm));
    const r = await applyTurn(state, { mode: "speech", text: "Hola" }, settings, ports(llm));
    expect(r.state.coverage.surfaced.maleta).toBe("npc");
  });

  it("ends the scene when coverage completes", async () => {
    const llm = new FakeLlm()
      .on("narrator", narratorOpen)
      .on("character", JSON.stringify({ say: "¿Y su maleta?", do: "" }));
    const state = sceneFrom(brief, "es", ports(llm));
    const r = await applyTurn(state, { mode: "speech", text: "Hola" }, settings, ports(llm));
    expect(r.ending).toEqual({ reason: "coverage", outcome: "succeeded" });
  });

  it("does not END on a resolved goal — it asks for a new one", async () => {
    // Won or lost, a resolved goal used to end the scene, which meant a scene
    // could finish owing eleven of its fifteen words. The goal resolving now
    // means the SCENE needs a new goal; the session ends when the words are
    // done, or when the learner says so.
    const llm = new FakeLlm()
      .on("narrator", JSON.stringify({ narration: "She closes the desk.", speakers: [], goal: "failed" }))
      .on("character", JSON.stringify({ say: "No.", do: "" }));
    const state = sceneFrom({ ...brief, targets: ["nunca"], beats: [] }, "es", ports(llm));
    const r = await applyTurn(state, { mode: "speech", text: "Por favor" }, settings, ports(llm));
    expect(r.ending).toBeNull();
    expect(needsExtension(r.state)).toBe(true);
  });
});

describe("needsExtension", () => {
  const withCoverage = (outcome: SceneState["outcome"], lexicon: string[], surfaced: Record<string, "npc" | "player">) =>
    ({ outcome, coverage: { lexicon, quota: lexicon.length, surfaced } }) as SceneState;

  it("is true when the goal resolved and words remain", () => {
    expect(needsExtension(withCoverage("succeeded", ["a", "b"], { a: "player" }))).toBe(true);
    expect(needsExtension(withCoverage("failed", ["a", "b"], {}))).toBe(true);
  });

  it("is false while the goal is still open — there is nothing to re-plan around", () => {
    expect(needsExtension(withCoverage(null, ["a", "b"], {}))).toBe(false);
  });

  it("is false once every word has landed — that is an ending, not an extension", () => {
    expect(needsExtension(withCoverage("succeeded", ["a"], { a: "player" }))).toBe(false);
  });
});

describe("endingCheck", () => {
  it("does not end a scene merely for running long", () => {
    // The ceiling is a hint in the narrator's prompt, not a guillotine —
    // cutting an exchange off at turn 20 would be arbitrary.
    const llm = new FakeLlm();
    const state = { ...sceneFrom(brief, "es", ports(llm)), turn: 99 };
    expect(endingCheck(state)).toBeNull();
    expect(overrunning(state)).toBe(true);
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

  it("keeps the same scene, transcript and clock, with a new goal", async () => {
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
  });

  it("tells the planner what has already been used, so it reaches elsewhere", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(second));
    const p = ports(llm);
    const first = sceneFrom(brief, "es", p);
    await continueScene(
      { ...first, coverage: { lexicon: ["maleta"], quota: 1, surfaced: { maleta: "player" } } },
      plannerInput,
      p,
    );
    expect(llm.promptsFor("planner").join()).toMatch(/prefer other words: maleta/);
  });

  it("does not wipe a returning character's memory", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(second));
    const p = ports(llm);
    const first = sceneFrom(brief, "es", p);
    const next = (await continueScene(first, plannerInput, p))!;
    expect(next.cast.channels.agent.length).toBeGreaterThan(0);
  });

  it("re-bases the plan so the new brief's beats are actually read", async () => {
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
    expect(next.brief.beats[next.turn - (next.planFrom ?? 0)].intent).toContain("scans your pass");
  });

  it("returns null when the continuation cannot be planned", async () => {
    const llm = new FakeLlm().on("planner", "nope");
    const p = ports(llm);
    expect(await continueScene(sceneFrom(brief, "es", p), plannerInput, p)).toBeNull();
  });
});

describe("recentTranscript", () => {
  it("renders the tail for a continuation prompt", () => {
    const state = sceneFrom(brief, "es", ports(new FakeLlm()));
    expect(recentTranscript(state)).toContain("You reach the counter");
  });
});

describe("a scene with nothing to chase", () => {
  // A planner that named no words leaves a quota of zero. That must not mean
  // "never ends" — `needsExtension` would fire on every resolved goal forever
  // and the scene would re-plan itself in place until the learner gave up.
  const bare = (outcome: SceneState["outcome"]) =>
    ({ outcome, coverage: { lexicon: [] as string[], quota: 0, surfaced: {} } }) as SceneState;

  it("ends on the goal instead of extending", () => {
    expect(needsExtension(bare("succeeded"))).toBe(false);
    expect(endingCheck(bare("succeeded"))).toEqual({ reason: "goal", outcome: "succeeded" });
    expect(endingCheck(bare("failed"))).toEqual({ reason: "goal", outcome: "failed" });
  });

  it("is still open while the goal is", () => {
    expect(endingCheck(bare(null))).toBeNull();
  });
});
