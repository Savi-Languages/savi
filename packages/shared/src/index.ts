// TypeScript mirrors of savi-core's serde output (camelCase via serde rename).
// Keep in lockstep with crates/savi-core/src/{event,stats}.rs.

export interface LearningEvent {
  id: string;
  kind: "heard";
  sourceApp: string | null;
  lang: string | null;
  text: string;
  heardAtMs: number;
  createdAtMs: number;
}

export interface TodayStats {
  eventsCaptured: number;
  minutesListened: number;
  topApp: string | null;
}

// ── Word events + bucket projections (vocab.rs) ─────────────────────────

export type WordEventKind =
  | "heard"
  | "read"
  | "mined"
  | "flagged"
  | "anki_seed"
  | "marked_known";

export interface WordEvent {
  id: string;
  kind: WordEventKind;
  lang: string;
  lemma: string;
  pos: string | null;
  source: string | null;
  /** Anki card interval in days; only meaningful for kind "anki_seed". */
  intervalDays: number | null;
  occurredAtMs: number;
  createdAtMs: number;
}

/** Computed word state; untracked lemmas have no bucket at all. */
export type Bucket = "new" | "word_box" | "known";

export interface LemmaSummary {
  lemma: string;
  exposures: number;
  /** Distinct days with exposure events (same-day repeats count once). */
  exposureDays: number;
  lastSeenMs: number;
  /** Word-box only: enough spaced listening to show the graduate confirm. */
  graduationCandidate: boolean;
}

/** Known is excluded by definition. */
export interface BucketReport {
  new: LemmaSummary[];
  wordBox: LemmaSummary[];
}

// ── Level-1 / Level-2 split (restructure 2026-06; encounter.rs) ─────────
// The two source streams that replace WordEvent. Exposures become raw
// surface TokenEncounters (Level 1, lemmatized only at Level 2);
// LearningActions are the deliberate/import, already-lemma-resolved events.
// WordEvent/LearningEvent above remain until the daemon migration lands.

/** Level-1 raw output: one surface-token encounter, NOT lemmatized. */
export interface TokenEncounter {
  id: string;
  lang: string;
  surface: string;
  reading: string | null;
  pos: string | null;
  source: string | null;
  /** An inline gloss (translation label) was displayed for this token at
   *  encounter time (SV-12/13 watching UX). Aided vs bare exposure. Absent
   *  in pre-gloss events (serde default false on the Rust side). */
  glossed?: boolean;
  occurredAtMs: number;
  createdAtMs: number;
}

export type ActionKind = "mined" | "flagged" | "anki_seed" | "marked_known";

/** Deliberate or imported, already lemma-resolved word-level evidence. */
export interface LearningAction {
  id: string;
  kind: ActionKind;
  lang: string;
  lemma: string;
  pos: string | null;
  source: string | null;
  /** Anki card interval in days; only meaningful for kind "anki_seed". */
  intervalDays: number | null;
  occurredAtMs: number;
  createdAtMs: number;
}

// ── Sync wire types (sync.rs) ───────────────────────────────────────────
// Push-only: a client POSTs a batch (idempotent on the client UUID). There is
// no pull and no cursor — clients read derived state (Level-2) from the cloud.
// The desktop drains the daemon's outbox (`GET /v2/outbox` → `EventBatch`) and
// pushes it to the cloud itself.

export interface EventBatch {
  encounters: TokenEncounter[];
  actions: LearningAction[];
}

export interface PushResponse {
  stored: number;
  maxSeq: number;
}
