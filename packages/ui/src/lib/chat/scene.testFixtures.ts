import type { ScenePorts } from "./beat";
import { FakeGloss, FakeLlm } from "./testing/fakeLlm";
import type { SceneBrief, TargetWord } from "./types";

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

export { brief, plannerInput, ports, orchestratorOpen, settings, pool };
