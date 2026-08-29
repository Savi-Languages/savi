import { describe, expect, it } from "vitest";
import type { ScenePorts } from "./beat";
import {
  applyTurn,
  continueScene,
  endingCheck,
  overrunning,
  planScene,
  recentTranscript,
  sceneFrom,
  steer,
} from "./scene";
import { FakeGloss, FakeLlm } from "./testing/fakeLlm";
import type { SceneBrief, TargetWord } from "./types";
import { NARRATOR, PLAYER } from "./types";

const brief: SceneBrief = {
  title: "Check-in",
  setting: "An airline counter.",
  goal: "Check the suitcase through.",
  opening: "You reach the counter. The agent looks up.",
  cast: [{ id: "agent", name: "Lucía", role: "agent", voice: "brisk", knows: "k", wants: "w" }],
  beats: [{ intent: "She asks for your passport", pull: ["maleta"] }],
  targets: ["maleta"],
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

  it("starts coverage from the brief's targets", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.coverage.planned).toEqual(["maleta"]);
    expect(state.coverage.surfaced).toEqual({});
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

  it("ends the scene when the goal is LOST, not only when it is won", async () => {
    // A scene you lost is a scene. Treating only success as an ending would
    // leave a failed errand running forever.
    const llm = new FakeLlm()
      .on("narrator", JSON.stringify({ narration: "She closes the desk.", speakers: [], goal: "failed" }))
      .on("character", JSON.stringify({ say: "No.", do: "" }));
    const state = sceneFrom({ ...brief, targets: ["nunca"], beats: [] }, "es", ports(llm));
    const r = await applyTurn(state, { mode: "speech", text: "Por favor" }, settings, ports(llm));
    expect(r.ending).toEqual({ reason: "goal", outcome: "failed" });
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
      { ...first, coverage: { planned: ["maleta"], surfaced: { maleta: "player" } } },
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
