import type { Bucket, EncounterContext } from "./vocabulary";

// ── AI translation (POST /v2/ai/translate) — cloud AI proxy (SV-16) ──────

// ── AI proxy + per-line glossing (SV-10 consumers) ───────────────────────

/** One message in a chat completion. `role` is `system` | `user` |
 *  `assistant`; the cloud passes it through, and the Anthropic path hoists
 *  system messages into its own top-level field. */
export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** End a prompt-cache prefix after this message. Mark the stable head of
   *  a prompt that REPEATS (a scene's character and orchestrator prompts, every
   *  turn); leave one-shot prompts unmarked, since a cache write nobody
   *  reads back costs more than no cache. Optional and off by default. */
  cache?: boolean;
}

export interface AiChatResponse {
  text: string;
  /** Which provider served it — a user's own key shows up here too. */
  provider: string;
  model: string;
  /** Stopped at `maxTokens` rather than finishing. Never cache one. */
  truncated: boolean;
  /** Token accounting as the provider reported it, when it did. `cacheRead`
   *  is what prompt caching actually served — the only way to know a cache
   *  marker did anything, since one below the model's minimum prefix is
   *  ignored without a word. */
  usage?: AiUsage;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** A saved scene's metadata (SV-10) — no transcript; see `getChatSession`. */
export interface ChatSessionSummary {
  id: string;
  lang: string;
  title: string;
  goal: string;
  targetLemmas: string[];
  coveredLemmas: string[];
  turnCount: number;
  outcome: "succeeded" | "failed" | "abandoned" | null;
  startedAtMs: number;
  endedAtMs: number | null;
  updatedAtMs: number;
}

export interface ChatSessionDetail extends ChatSessionSummary {
  /** The scene's HEAD — brief and opening lines. `null` when the stored
   *  object is missing; a row can outlive it. */
  transcript: unknown | null;
  /** One entry per turn, in order (SV-10). A turn whose object is missing is
   *  `null` IN PLACE rather than dropped, so a gap cannot silently rewrite the
   *  conversation. Absent on a scene saved before the transcript was split. */
  parts?: (unknown | null)[];
}

export interface TranscribeResponse {
  /** The words heard. Empty when the clip held no speech — a real answer. */
  text: string;
  provider: string;
  model: string;
}

/** Why a word gets no gloss label. **Absent means gloss it.** */
export type GlossSkip =
  "known" | "function-word" | "untokenized" | "no-analyzer";

export interface GlossWord {
  /** Echoed verbatim, so the caller matches without ordering assumptions. */
  word: string;
  /** The dictionary form the surface resolved to; absent if unanalyzable. */
  lemma?: string;
  skip?: GlossSkip;
  /** Recall probability of the lemma in [0,1]; 0 for an untracked word. */
  proficiency?: number;
  gloss?: string;
}

export interface GlossResponse {
  words: GlossWord[];
  /** The `review.glossThreshold` in force, echoed so no second round trip. */
  threshold: number;
  generatedAt: number;
}

export interface TranslateResponse {
  /** The translated text. */
  text: string;
  /** Which provider served it: "deepl" or "llm:<provider>". */
  provider: string;
  /**
   * DeepL's detected source language (uppercase ISO), when it served the call.
   */
  detectedSourceLang?: string;
}

// ── Synthesis (GET /v2/episodes/{id}/synthesis) ─────────────────────────

export interface SynthesisEntry {
  lemma: string;
  reading: string;
  pos: string;
  occurrences: number;
  lineIndexes: number[];
  bucket: Bucket;
}

export interface SynthesisReport {
  episodeId: string;
  lang: string;
  reportableTokens: number;
  knownTokens: number;
  new: SynthesisEntry[];
  wordBox: SynthesisEntry[];
}

// ── Cloud heard-by-text (POST /v2/events/heard) — Drive-sourced playback ──

export interface HeardTextPayload {
  /** Native durable events must never use the legacy non-idempotent route. */
  requireReceipt?: boolean;
  /** Immutable listening-event ID; reuse on retries, never on another play. */
  eventId?: string;
  lang: string;
  /**
   * The subtitle line text; the cloud tokenizes it (web/phone have no
   * analyzer).
   */
  text: string;
  source?: string;
  occurredAtMs?: number;
  /** Context for every token in `text`. Omitted = `bare` (plain playback). */
  encounterContext?: EncounterContext;
  /** One token to treat differently — the reviewer names the card's own word
   *  so the line does not record it as merely incidental. */
  focusSurface?: string;
  /** Context for `focusSurface`. Ignored without it. */
  focusContext?: EncounterContext;
  /** Record only the tokens with these surfaces (case-insensitive). Absent =
   *  every reportable token. Lets one sentence be credited in parts while the
   *  analyzer still reads the whole sentence it was said in. */
  onlySurfaces?: string[];
}

export interface HeardTextResponse {
  lemmas: number;
  /** Terminal success: the retry window passed and no exposure was recorded. */
  expired?: boolean;
  /** Echoed only by receipt-aware servers when eventId was supplied. */
  eventId?: string;
}
