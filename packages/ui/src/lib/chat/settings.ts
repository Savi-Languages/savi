// The learner's difficulty dials for scene practice (SV-10).
//
// Split into two groups on purpose, because they are different KINDS of
// control:
//
//   GLOBAL (here) — the standing pitch of the exercise. Narration language,
//   whether NPC speech comes with its text, whether you type or speak. Set
//   once, and they define how hard scenes are in general.
//
//   ON-DEMAND (not here, they live in the scene view) — tapping a word for a
//   gloss, revealing hidden text, asking how you should have said something.
//   Per-moment escape hatches, deliberately not persisted: needing one now
//   says nothing about wanting it always.
//
// The Advanced group is the machinery behind "measure and steer": which recall
// probability counts as not-knowing a word, how many unknown words in a line
// is too many, and whether to label them unprompted.
//
// Stored as `chat.*` leaves in the roaming settings KV, which SV-16 groups
// back together by first segment — so unlike a consent record, a dotted key is
// exactly right here.

import { useEffect, useState } from "react";
import type { ApiClient } from "../api";
import type { DifficultyThresholds } from "./difficulty";
import { DEFAULT_THRESHOLDS } from "./difficulty";

export interface ChatSettings {
  /** Stage directions and narration in the learner's own language, or the
   *  target language for a harder scene. Speech is ALWAYS the target
   *  language — that is the exercise, not a setting. */
  narrationInTarget: boolean;
  /** Show an NPC's words as text alongside the voice, or make it listening
   *  practice with a reveal available on demand. */
  npcTextWithAudio: boolean;
  /** Speak your turn by default rather than typing it. Applies only to
   *  SPEECH; a non-verbal action is always typed. */
  speakByDefault: boolean;
  /** Read NPC lines aloud at all. */
  voiceOut: boolean;
  thresholds: DifficultyThresholds;
  /** The model scenes run on, per provider (`chat.model.<provider>`) —
   *  separate from the everyday `ai.model.<provider>`. Scenes are the one
   *  place a prompt cache pays: a cached Sonnet 5 beat costs about what an
   *  uncached Haiku one does, so a learner can run scenes on Sonnet and leave
   *  everything else on Haiku. Sent on every scene call as `model`. */
  model: Record<string, string>;
}

export const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  // Narration in the learner's own language by default: it is scaffolding,
  // not the exercise, and making it target-language raises difficulty in a way
  // that has nothing to do with speaking.
  narrationInTarget: false,
  // Text alongside audio by default. Audio-only is the harder mode and should
  // be chosen, not defaulted into on someone's first scene.
  npcTextWithAudio: true,
  speakByDefault: false,
  voiceOut: true,
  thresholds: DEFAULT_THRESHOLDS,
  model: {},
};

const KEY = "chat";

function clamp01(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1
    ? v
    : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

/** Read a stored blob into settings, filling anything missing or nonsensical
 *  from the defaults. A threshold of 0 or 1 is silently ignored rather than
 *  honoured: 0 would flag nothing and 1 would flag everything, with no visible
 *  reason either way — the same reasoning `/v2/gloss` applies to its own
 *  threshold. */
export function parseChatSettings(value: unknown): ChatSettings {
  const v = (value ?? {}) as Record<string, unknown>;
  const t = (v.thresholds ?? {}) as Record<string, unknown>;
  return {
    narrationInTarget: bool(
      v.narrationInTarget,
      DEFAULT_CHAT_SETTINGS.narrationInTarget,
    ),
    npcTextWithAudio: bool(
      v.npcTextWithAudio,
      DEFAULT_CHAT_SETTINGS.npcTextWithAudio,
    ),
    speakByDefault: bool(
      v.speakByDefault,
      DEFAULT_CHAT_SETTINGS.speakByDefault,
    ),
    voiceOut: bool(v.voiceOut, DEFAULT_CHAT_SETTINGS.voiceOut),
    thresholds: {
      recall: clamp01(t.recall, DEFAULT_THRESHOLDS.recall),
      unknownRatio: clamp01(t.unknownRatio, DEFAULT_THRESHOLDS.unknownRatio),
      autoGloss: bool(t.autoGloss, DEFAULT_THRESHOLDS.autoGloss),
    },
    model: modelMap(v.model),
  };
}

function modelMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object") return {};
  const out: Record<string, string> = {};
  for (const [provider, m] of Object.entries(v as Record<string, unknown>)) {
    if (typeof m === "string" && m.trim() !== "") out[provider] = m.trim();
  }
  return out;
}

export async function loadChatSettings(api: ApiClient): Promise<ChatSettings> {
  try {
    const res = await api.getSettings();
    return parseChatSettings(res.settings[KEY]?.value);
  } catch {
    return DEFAULT_CHAT_SETTINGS;
  }
}

export async function saveChatSettings(
  api: ApiClient,
  next: ChatSettings,
): Promise<void> {
  await api.putSetting(KEY, next, Date.now());
}

/** The learner's own language, for narration, glosses and the debrief.
 *
 *  Its own flat key rather than a `chat.*` leaf: it is not a scene setting.
 *  Glossing, the debrief and (later) the extension's hardcoded 'en' all want
 *  the same answer, and burying it under `chat` would make the next consumer
 *  reach into a feature's namespace for a profile fact. */
export const NATIVE_LANGUAGE_KEY = "nativeLanguage";
export const DEFAULT_NATIVE_LANGUAGE = "en";

export function parseNativeLanguage(value: unknown): string {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : DEFAULT_NATIVE_LANGUAGE;
}

export async function loadNativeLanguage(api: ApiClient): Promise<string> {
  try {
    const res = await api.getSettings();
    return parseNativeLanguage(res.settings[NATIVE_LANGUAGE_KEY]?.value);
  } catch {
    return DEFAULT_NATIVE_LANGUAGE;
  }
}

/** React hook over both, loaded once per mount. */
export function useChatSettings(api: ApiClient): {
  settings: ChatSettings;
  nativeLanguage: string;
  loaded: boolean;
  update(next: ChatSettings): Promise<void>;
} {
  const [settings, setSettings] = useState(DEFAULT_CHAT_SETTINGS);
  const [nativeLanguage, setNativeLanguage] = useState(DEFAULT_NATIVE_LANGUAGE);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .getSettings()
      .then((res) => {
        if (!alive) return;
        setSettings(parseChatSettings(res.settings[KEY]?.value));
        setNativeLanguage(
          parseNativeLanguage(res.settings[NATIVE_LANGUAGE_KEY]?.value),
        );
      })
      .catch(() => {})
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [api]);

  return {
    settings,
    nativeLanguage,
    loaded,
    async update(next: ChatSettings) {
      // Optimistic, unlike consent: a lost toggle is an annoyance, not a
      // broken promise, and blocking the UI on a round trip for a checkbox
      // would make the panel feel dead.
      setSettings(next);
      await saveChatSettings(api, next);
    },
  };
}
