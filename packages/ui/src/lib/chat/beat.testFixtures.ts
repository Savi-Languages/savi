import type { ScenePorts, TurnInput } from "./beat";
import { createCast } from "./cast";
import { FakeGloss, FakeLlm } from "./testing/fakeLlm";
import type { PersonaSheet, SceneBrief, SceneState } from "./types";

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

export { orchestratorOk, input, scene, persona, settings, ports };
