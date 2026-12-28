import { createCast } from "../../../packages/ui/src/lib/chat/cast";
import { toSaveBody } from "../../../packages/ui/src/lib/chat/persistence";
import { PLAYER } from "../../../packages/ui/src/lib/chat/types";
import type {
  SceneBrief,
  SceneState,
} from "../../../packages/ui/src/lib/chat/types";
const brief: SceneBrief = {
  title: "みかんを二つ",
  setting: "A fruit stall in the morning market.",
  goal: "Buy two mandarins",
  opening: "A fruit stall in the morning market.",
  cast: [
    {
      id: "agent",
      name: "Shopkeeper",
      role: "agent",
      voice: "brisk",
      knows: "k",
      wants: "w",
    },
  ],
  beats: [{ intent: "asks", pull: ["みかん"] }],
  targets: ["はい", "お願いします", "みかん", "いくつ"],
  lexicon: ["はい", "お願いします", "みかん", "いくつ"],
};

const scene: SceneState = {
  id: "s1",
  lang: "ja",
  brief,
  cast: createCast(brief.cast),
  transcript: [
    {
      id: "l1",
      speaker: "agent",
      say: "みかん、どうですか。",
      did: "",
      atMs: 10,
    },
    {
      id: "l2",
      speaker: PLAYER,
      say: "はい、お願いします。",
      did: "",
      atMs: 20,
    },
    {
      id: "l3",
      speaker: "agent",
      say: "いくついりますか。",
      did: "",
      atMs: 30,
    },
  ],
  coverage: {
    lexicon: ["はい", "お願いします", "みかん", "いくつ"],
    surfaced: {
      はい: "player",
      お願いします: "player",
      みかん: "npc",
      いくつ: "npc",
    },
  },
  present: ["agent"],
  turn: 1,
  outcome: null,
  startedAtMs: Date.now(),
};

const glossed = {
  l1: [{ word: "みかん", lemma: "みかん", gloss: "mandarin oranges" }],
};

export const practiceScene = {
  ...toSaveBody(scene, glossed, null),
  parts: [],
  updatedAtMs: Date.now(),
};
