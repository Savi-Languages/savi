// The LLM providers a user may supply their own key for (SV-10).
//
// This list MIRRORS `crates/savi-cloud/src/keys.rs::SEALED_PROVIDERS`, and the
// ids must match `ai.rs`'s provider names character for character — that
// string is the join between a stored row and a chain entry, so a typo here
// stores a key the chain will never look at. `providerIds()` exists so a test
// can assert the mirror rather than trusting it.

import type { UserApiKey } from "./types";

export interface AiProviderSpec {
  /** Wire id — must match savi-cloud's provider name exactly. */
  id: string;
  /** What to call it in the UI. */
  name: string;
  /** What savi spends when the user names no model. Shown so the choice is
   *  informed rather than a blank box — which makes it a user-facing CLAIM
   *  about what runs, so it must equal `ai.rs`'s `DEFAULT_*_MODEL`. A
   *  savi-cloud test reads THIS file and asserts exactly that (it lives on
   *  the Rust side because that is where the constants are). */
  defaultModel: string;
  /** What the STRONG chain — learning cards, watch review, discovery — spends
   *  on this provider when the user names nothing (`ai.learningModel`). Only
   *  the providers in that chain have one. The same promise as
   *  `defaultModel`, held to `ai.rs`'s `STRONG_*_MODEL` by the same test. */
  learningModel?: string;
  /** Models offered in the settings dropdown, best-known first.
   *
   *  A short hand-kept list, and it WILL rot — that is the nature of model
   *  ids, and the reason the dropdown also keeps whatever the user already
   *  chose even when it is not here. Never presented as exhaustive. */
  models: string[];
  /** Example model ids, for the placeholder. Name ONLY ids that have been
   *  verified with a real completion — a model listed by a provider's
   *  `/models` endpoint is not proof it can be called, and suggesting a dead
   *  id here hands the user the exact 404 that broke the chain on
   *  2026-08-30. */
  modelHint: string;
  /** Where to get a key. */
  keysUrl: string;
  /** DeepL translates; it never serves a chat completion. Kept in the same
   *  list because it is the same row, the same route and the same sealing. */
  kind: "chat" | "translate";
}

export const AI_PROVIDERS: AiProviderSpec[] = [
  {
    id: "anthropic",
    models: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5-20251001"],
    name: "Anthropic",
    defaultModel: "claude-haiku-4-5-20251001",
    learningModel: "claude-opus-5",
    modelHint: "claude-opus-5, claude-sonnet-5",
    keysUrl: "console.anthropic.com",
    kind: "chat",
  },
  {
    id: "openai",
    models: ["gpt-4o", "gpt-4o-mini", "o4-mini"],
    name: "OpenAI",
    defaultModel: "gpt-4o-mini",
    modelHint: "gpt-4o, gpt-4o-mini",
    keysUrl: "platform.openai.com",
    kind: "chat",
  },
  {
    id: "openrouter",
    models: [
      "qwen/qwen-2.5-72b-instruct",
      "meta-llama/llama-3.3-70b-instruct",
      "deepseek/deepseek-chat",
    ],
    name: "OpenRouter",
    defaultModel: "qwen/qwen-2.5-72b-instruct",
    learningModel: "google/gemini-3.1-pro-preview",
    modelHint: "vendor/model",
    keysUrl: "openrouter.ai",
    kind: "chat",
  },
  {
    id: "gemini",
    models: ["gemini-flash-latest", "gemini-pro-latest"],
    name: "Google Gemini",
    defaultModel: "gemini-flash-latest",
    learningModel: "gemini-3.1-pro-preview",
    modelHint: "gemini-flash-latest",
    keysUrl: "aistudio.google.com",
    kind: "chat",
  },
  {
    id: "groq",
    // `llama-3.3-70b-versatile` is gone from Groq (bb1287c found it 404ing);
    // offering it sent a user's key to a model that fails every call.
    models: ["openai/gpt-oss-120b"],
    name: "Groq",
    defaultModel: "openai/gpt-oss-120b",
    modelHint: "openai/gpt-oss-120b",
    keysUrl: "console.groq.com",
    kind: "chat",
  },
  {
    id: "cerebras",
    // Likewise `llama-3.3-70b` on Cerebras.
    models: ["gpt-oss-120b"],
    name: "Cerebras",
    defaultModel: "gpt-oss-120b",
    modelHint: "gpt-oss-120b",
    keysUrl: "cloud.cerebras.ai",
    kind: "chat",
  },
  {
    id: "deepl",
    models: [],
    name: "DeepL",
    defaultModel: "—",
    modelHint: "",
    keysUrl: "deepl.com/pro-api",
    kind: "translate",
  },
];

export function providerIds(): string[] {
  return AI_PROVIDERS.map((p) => p.id);
}

export function findProvider(id: string): AiProviderSpec | undefined {
  return AI_PROVIDERS.find((p) => p.id === id);
}

/** Display name, falling back to the raw id so an id this build doesn't know
 *  (a newer cloud, an older client) still renders as something. */
export function providerName(id: string): string {
  return findProvider(id)?.name ?? id;
}

/**
 * Whether this row belongs in the AI section rather than the OpenSubtitles one.
 */
export function isAiProvider(id: string): boolean {
  return AI_PROVIDERS.some((p) => p.id === id);
}

/** What model a stored key will actually be spent on: the user's choice, or
 *  savi's default for that provider. Never blank — "unset" is a real answer
 *  the user should be able to read. */
export function effectiveModel(
  key: Pick<UserApiKey, "provider" | "model">,
): string {
  const chosen = key.model?.trim();
  if (chosen) return chosen;
  return findProvider(key.provider)?.defaultModel ?? "default";
}

/** The user's keys in the order the cloud will actually spend them: most
 *  recently added first, matching `user_ai`'s `rows.iter().rev()`.
 *
 *  Sorted here rather than trusting the response order, because the endpoint
 *  serves the OpenSubtitles section too and that one wants oldest-first (its
 *  quota loop burns through keys in age order). Listing these in any other
 *  order would make the screen quietly disagree with the chain. */
export function inPrecedenceOrder<T extends Pick<UserApiKey, "createdAtMs">>(
  keys: T[],
): T[] {
  return [...keys].sort((a, b) => b.createdAtMs - a.createdAtMs);
}

/** Whether `model` is worth sending. A translate-only provider has no model,
 *  and the server rejects one for `opensubtitles`. */
export function acceptsModel(id: string): boolean {
  return findProvider(id)?.kind === "chat";
}

/** The providers this user can actually reach, from the keys they hold.
 *
 *  The dropdown is built from THIS, not from the full list: offering a model
 *  behind a provider with no key is offering something that cannot be spent,
 *  and the resulting 502 would name a provider the learner never chose.
 *
 *  "Cannot be spent" is the SERVER's rule, not this filter's: savi-cloud
 *  applies a chosen model to the user's own keys only (`ChatProvider::own`),
 *  so a stored choice whose key is later deleted is ignored rather than
 *  billed to savi's. This list only keeps the UI from offering it. */
export function reachableProviders(
  keys: readonly UserApiKey[],
): AiProviderSpec[] {
  const held = new Set(keys.map((k) => k.provider));
  return AI_PROVIDERS.filter((p) => p.kind === "chat" && held.has(p.id));
}

/** What to offer for a provider: the known list, plus whatever the user has
 *  already chosen if it is not in it.
 *
 *  Model ids rot, and a dropdown that silently drops the id someone is
 *  currently using would change their model by rendering. */
export function modelChoices(
  spec: AiProviderSpec,
  chosen: string | undefined,
  /** Which default leads the list: the everyday one, or the strong chain's. */
  lead: "default" | "learning" = "default",
): string[] {
  const current = chosen?.trim();
  const first =
    lead === "learning"
      ? (spec.learningModel ?? spec.defaultModel)
      : spec.defaultModel;
  const known = [first, spec.defaultModel, ...spec.models];
  const out = [...new Set(known)];
  if (current && !out.includes(current)) out.unshift(current);
  return out;
}
