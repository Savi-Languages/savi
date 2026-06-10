// Mirrors of the savi daemon HTTP API contract (Rust serde camelCase).
// Kept self-contained on purpose — the player talks to the daemon over HTTP
// and must not grow compile-time coupling to other packages.

// ── Episodes ─────────────────────────────────────────────────────────────

export interface EpisodeSummary {
  id: string;
  title: string;
  lang: string;
  lineCount: number;
  durationMs: number;
}

export interface EpisodesResponse {
  episodes: EpisodeSummary[];
}

// ── Sidecar (GET /api/episodes/{id}) ─────────────────────────────────────
// `startMs`/`endMs` on lines are CONDENSED-timeline times (post-cut audio);
// `source*Ms` fields refer back to the original media timeline.

export interface SidecarSpan {
  sourceStartMs: number;
  sourceEndMs: number;
  condensedStartMs: number;
}

export interface SidecarLine {
  index: number;
  text: string;
  startMs: number;
  endMs: number;
  sourceStartMs: number;
}

export interface Sidecar {
  title: string;
  source: string;
  lang: string;
  spans: SidecarSpan[];
  lines: SidecarLine[];
}

// ── Events ───────────────────────────────────────────────────────────────

export interface HeardPayload {
  episodeId: string;
  lineId: number;
  mediaTimeMs: number;
}

export interface HeardResponse {
  /** Count of reportable lemmas the daemon recorded for the line. */
  lemmas: number;
}

export interface FlagPayload {
  episodeId: string;
  lineId: number;
}

/** Matches @savi/shared `Bucket` (serde snake_case values). */
export type Bucket = "new" | "word_box" | "known";

export interface FlaggedWord {
  lemma: string;
  reading: string;
  bucket: Bucket;
}

export interface FlagResponse {
  flagged: FlaggedWord[];
}

export interface MarkKnownPayload {
  lang: string;
  lemma: string;
}

export interface MarkKnownResponse {
  ok: boolean;
}

// ── Synthesis (GET /api/episodes/{id}/synthesis) ─────────────────────────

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
