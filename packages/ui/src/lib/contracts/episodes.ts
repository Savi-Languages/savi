// Mirrors of the savi daemon HTTP API contract (Rust serde camelCase).
// Kept self-contained on purpose — the player talks to the daemon over HTTP
// and must not grow compile-time coupling to other packages.

// ── Episodes ─────────────────────────────────────────────────────────────

export interface EpisodeSummary {
  id: string;
  title: string;
  lang: string | null;
  lineCount: number;
  durationMs: number;
  /** Captures (takes) folded into this episode. >1 means the takes
   * dashboard has a choice to offer. Absent on legacy cached summaries. */
  takeCount: number;
  /** Durable capture identity (null for legacy/ingested episodes). Unlike the
   * recyclable `id` path, this is stable per real-world episode — used to dedup
   * local vs Drive episodes so a reclaimed path can't hide a distinct one. */
  captureId?: string | null;
  /** The show name VERBATIM as captured ("Go! Live Your Way") — the id's
   * folder component is its sanitized shadow. Null/absent for legacy,
   * ingested, and Drive episodes; display falls back to the id folder. */
  show?: string | null;
  /** The show's STABLE platform id ("netflix:80209013"). Display names drift
   * with the profile's UI language; the library groups by this, falling back
   * to the (sanitized) show folder where absent. */
  showId?: string | null;
  /** When the episode's deliverable was last written (daemon: sidecar mtime;
   *  Drive: the file's createdTime). Absent on older daemons and on cached
   *  summaries — sorts LAST rather than first, so a missing timestamp can't
   *  masquerade as brand new. */
  createdAtMs?: number | null;
}

export interface EpisodesResponse {
  episodes: EpisodeSummary[];
}

// ── Takes (multi-capture accumulator dashboard) ──────────────────────────

export interface TakeSummary {
  takeId: string;
  /** Capture finish time (ms since epoch). */
  createdAtMs: number;
  /** Furthest media-time this take reaches (its last captured second). */
  durationMs: number;
  /** Merged, disjoint media-time ranges this take has audio for. */
  coveredRanges: [number, number][];
  enabled: boolean;
}

export interface TakesResponse {
  libraryId: string;
  /**
   * Furthest media-time any take reaches — natural width for a coverage bar.
   */
  episodeMaxMs: number;
  /** Takes in priority order (index 0 wins overlaps). */
  takes: TakeSummary[];
}

/** Reorder (permutation of take ids) and/or flip enable flags, then rebuild. */
export interface SelectTakesPayload {
  order?: string[];
  enabled?: Record<string, boolean>;
}

export interface SelectTakesResponse {
  ok: boolean;
  totalLines: number;
  keptDurationMs: number;
}

// ── Sidecar (GET /v2/episodes/{id}) ─────────────────────────────────────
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

/// How much to trust an episode's transcript text. Absent on episodes ingested
/// before provenance was recorded, and on manual ingests where it isn't known.
/// `"autoTranslated"` never reaches a stored sidecar — YouTube ingest refuses
/// it — but it is part of the wire enum.
export type CaptionTrust = "human" | "auto" | "autoTranslated";

export interface Sidecar {
  title: string;
  source: string;
  lang: string;
  /** Show identity stamped by the daemon's rebuild — travels with the
   *  deliverable through upload → restore. Absent on older sidecars. */
  show?: string | null;
  showId?: string | null;
  captionTrust?: CaptionTrust;
  spans: SidecarSpan[];
  lines: SidecarLine[];
}
