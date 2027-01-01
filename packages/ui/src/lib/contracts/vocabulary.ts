// ── Events ───────────────────────────────────────────────────────────────

/** Mirror of savi-core's EncounterContext (snake_case canonical strings).
 *  Duplicated from @savi/shared rather than imported — this file is
 *  deliberately dependency-free (see the header). */
export type EncounterContext =
  | "bare"
  | "glossed"
  | "hover_glossed"
  | "review_comprehension"
  | "review_production"
  | "review_audio"
  | "line_incidental";

interface QueuedLineIdentity {
  queueId?: string;
  occurredAtMs?: number;
}

export interface HeardPayload extends QueuedLineIdentity {
  episodeId: string;
  lineId: number;
  mediaTimeMs: number;
}

export interface HeardResponse {
  /** Count of reportable lemmas the daemon recorded for the line. */
  lemmas: number;
}

export interface FlagPayload extends QueuedLineIdentity {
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

// ── Words report (GET /v2/words/{lang}/report) ──────────────────────────

export interface LemmaSummary {
  lemma: string;
  exposures: number;
  /** Distinct days with exposure events (same-day repeats count once). */
  exposureDays: number;
  lastSeenMs: number;
  /** Word-box only: enough spaced listening to show the graduate confirm. */
  graduationCandidate: boolean;
}

/** Known is excluded by definition (mirrors savi-core's BucketReport). */
export interface WordsReport {
  new: LemmaSummary[];
  wordBox: LemmaSummary[];
}

/** Known-INCLUSIVE per-lemma bucket map (GET /v2/words/{lang}/buckets).
 *  Untracked lemmas are absent. Glossing (SV-13) reads this to skip Known
 *  words; `WordsReport` cannot, since it omits Known. */
export interface WordsBuckets {
  buckets: Record<string, Bucket>;
  review?: { lang: string; dueAtMs: Record<string, number> };
}

// ── Lexical coverage by frequency band (SV-22) ───────────────────────────

export interface BandCoverage {
  /** 1-based; band 1 is the commonest 1000 words of the source corpus. */
  band: number;
  /** The RANK range, e.g. "1–1000". */
  label: string;
  /** The bin's half-open rank interval, `[startRank, endRank)` — the histogram
   *  x-axis is drawn from these, so the ticks land on bin edges. `0`/`0` for
   *  the off-list row, which has no place on the rank axis. */
  startRank: number;
  endRank: number;
  /** Distinct reportable lemmas the band contains — the denominator. Well
   *  below 1000, because function words are filtered out of the bands. */
  total: number;
  known: number;
  wordBox: number;
  new: number;
  /** Banded lemmas with no evidence yet — the room left to grow. */
  untracked: number;
}

/** One WordNet semantic domain the user has vocabulary in. */
export interface DomainCoverage {
  /** WordNet's lexicographer file, e.g. "noun.food". */
  domain: string;
  /** Display form, POS prefix stripped: "Food". */
  label: string;
  known: number;
  wordBox: number;
  new: number;
}

/** Sort keys the word list accepts. `urgent` leads by default; `proficiency`
 *  is weakest-first, because the list is a study tool. */
export type WordListSort =
  "urgent" | "proficiency" | "recent" | "alpha" | "exposures";

export interface WordListQuery {
  /** Case- and accent-insensitive substring match on the lemma. */
  q?: string;
  bucket?: Bucket;
  sort?: WordListSort;
  /** Clamped server-side to [1, 200]; default 20. */
  limit?: number;
  offset?: number;
}

export interface WordListRow {
  lemma: string;
  bucket: Bucket;
  exposures: number;
  /** Distinct UTC days with an exposure. */
  exposureDays: number;
  lastSeenMs: number;
  /** Exposure-weighted mean retrievability, [0,
     1]. `0` with no memory state. */
  proficiency: number;
  /** FSRS stability in days — how long the memory holds, and what the 21-day
   *  Known line is compared against. From the GOVERNING sense (the lowest
   *  stability one), as are `difficulty` and `retrievability`, so the three
   *  describe one card. `null` for a word with no card. */
  stability: number | null;
  /** FSRS difficulty, 1 (easy) – 10 (hard). Does not decay with time. */
  difficulty: number | null;
  /** Recall probability for the governing sense right now — the floor, where
   *  `proficiency` is a mean across senses. */
  retrievability: number | null;
  /** `null` for a word the scheduler has no card for — "not reviewable" and
   *  "not urgent" are different facts, so this is nullable, not 0.
   *
   *  Legacy score, retained for compatibility; `sort=urgent` now orders by
   *  `comprehensionGain`. */
  urgency: number | null;
  /** SV-45: expected comprehension gained by reviewing this word now, and what
   *  `sort=urgent` actually ranks on. `null` on the same rows `urgency` is
   *  null; absent entirely on a pre-SV-45 cloud. */
  comprehensionGain?: number | null;
  /** When the weakest sense decays past the 0.9 line; already past for a word
   *  in the backlog. `null` alongside a null `urgency`. */
  dueAtMs: number | null;
}

export interface WordListResponse {
  words: WordListRow[];
  /**
   * Matching rows BEFORE paging — drives "of N" and "is there another page".
   */
  total: number;
  offset: number;
  limit: number;
  generatedAt: number;
}

/** Words that ENTERED each bucket during one window.
 *
 *  Entry, not membership: a word that was `new` at the window start and is
 *  `wordBox` now counts as learning gained and not as seen gained, so a word
 *  contributes to at most one figure per window. */
export interface WindowGain {
  /** The instant this window opens, echoed back from the request — the client
   *  computed it from a local midnight, so the client is what maps it to a
   *  label. */
  fromMs: number;
  known: number;
  wordBox: number;
  new: number;
}

/** Headline counts for the Words tab — the counterpart of Learning Time's
 *  Total/Streak strip. Counted over the WHOLE vocabulary, banded or not. */
export interface WordsSummary {
  known: number;
  wordBox: number;
  new: number;
  /** Every lemma with any evidence — the three above summed. */
  tracked: number;
  /** Every window in one response, shortest first, so the selector below the
   *  headline never has to refetch. */
  gains: WindowGain[];
}

export interface DistributionResponse {
  summary: WordsSummary;
  bands: BandCoverage[];
  /** Met, but rarer than the shipped list reaches. No denominator. */
  offList: BandCoverage;
  /** Commonest first. Empty for a language with no shipped domain map. */
  supersenses: DomainCoverage[];
}
