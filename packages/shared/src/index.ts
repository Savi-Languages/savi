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
