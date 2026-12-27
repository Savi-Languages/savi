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
}

// ── Reviewer (SV-20, cloud /v2/review/*) ────────────────────────────────

export type ReviewDirection = "comprehension" | "production";

/** One sense card inside a word's (possibly multi-)card row. */
export interface ReviewSense {
  senseKey: string;
  /** The label to show — stored gloss history, or AI-generated when none. */
  gloss: string;
  /** True when AI-generated at session time (no stored label yet). */
  generated: boolean;
  /** Legacy score, retained for compatibility. **No longer the ranking key** —
   *  see `comprehensionGain`. Absent on a cloud older than SV-45. */
  urgency: number;
  /** SV-45: expected comprehension gained by reviewing this sense now —
   *  `p̂(word) × (E[recall at the horizon | reviewed] − E[… | not reviewed])`.
   *  This is what the session is ordered by. Optional because a pre-SV-45
   *  cloud does not send it; do not render "0" from a missing field. */
  comprehensionGain?: number;
  retrievability: number;
}

/** Where the learner met a word, in one of the forms it can be prompted with.
 *  The card rotates between them — per VIEW within a sitting (rating Again
 *  re-queues the card, and the repeat shows a different form and sentence) and
 *  per day across sittings — so the card teaches the LEMMA rather than one of
 *  its surfaces. */
export interface ReviewCardContext {
  /** The form as captured — `llevaba`, where the lemma is `llevar`. */
  surface: string;
  /** Provenance verbatim. `episode:<episodeId>:line:<n>` addresses a subtitle
   *  line and can be resolved to text; `ambient:<app>` cannot. */
  source?: string;
  atMs: number;
}

/** Mirror of savi_core::review::Selection — how a card reached the session. */
export type ReviewSelection = "urgency" | "exploration";

export interface ReviewCard {
  lemma: string;
  direction: ReviewDirection;
  /** Legacy score, retained for compatibility. Not the ranking key. */
  urgency: number;
  /** SV-45: expected comprehension gained by reviewing this word now — the
   *  key the session is ordered by. Absent on a pre-SV-45 cloud. */
  comprehensionGain?: number;
  /** SV-23: this card was drawn by the exploration slice, not by urgency —
   *  10% of each session is sampled uniformly so the log contains ratings that
   *  were NOT selected by the model being validated. Echoed back on the rating
   *  as `selection`; nothing else in the UI treats these cards differently. */
  exploration?: boolean;
  /** 1–3 senses; multi-sense words render side-by-side, rated per sense. */
  senses: ReviewSense[];
  /** The card's opening context — always `contexts[0]`. Kept for clients built
   *  against the older contract; prefer `contexts`. */
  context?: ReviewCardContext;
  /** Every candidate this card can prompt with, ALREADY in rotation order:
   *  successive entries walk distinct forms first, then second lines of each.
   *  The client indexes by view; it never needs to know the ordering rule.
   *
   *  Both keys are absent for a word with no encounter behind it (marked known
   *  by import). Which candidates actually resolve to a sentence is the
   *  client's business — the server cannot know that `ambient:Spotify` names
   *  no line — so prefer a resolvable one when choosing what to show. */
  contexts?: ReviewCardContext[];
}

/** GET /v2/review/{lang}/session */
export interface ReviewSessionResponse {
  cards: ReviewCard[];
  backlogSize: number;
  throughputPerDay: number;
  generatedAt: number;
}

/** GET /v2/review/{lang}/overview (SV-22 Review page). */
export interface ReviewOverviewResponse {
  backlogSize: number;
  /** Fixed bins over a `[0, 1]` **recall-deficit** axis (`1 - retrievability`
   *  of the weakest sense): 0 = just reviewed, 1 = fully forgotten. Always
   *  every bin, including empty ones, so the curve descends to zero instead of
   *  stopping short — and the axis never rescales, so reviewing visibly moves
   *  the mass left. */
  histogram: { binMin: number; binMax: number; count: number }[];
  throughputPerDay: number;
  /** True when `throughputPerDay` is the cold-start constant rather than a
   *  measurement. Never present it as the user's own pace when this is set —
   *  before any reviewing, they don't have one. Absent on an older cloud,
   *  which callers should treat as "unknown", i.e. don't claim a pace. */
  throughputIsDefault?: boolean;
  /** DISTINCT words graded since the `reviewedSinceMs` the client sent.
   *  Absent when it sent none, or on an older cloud — absent means "unknown",
   *  never zero, so a client must not render "0 reviewed" from a missing
   *  field. */
  reviewedSince?: number;
  generatedAt: number;
}

/** GET /v2/words/{lang}/proficiency — absent lemma ⇒ 0 ⇒ gloss it. */
export interface WordsProficiency {
  proficiency: Record<string, number>;
  generatedAt: number;
}

/** One rating posted from the reviewer: the ReviewEvent plus its paired
 *  review-context TokenEncounter, ingested together via POST /v2/events. IDs
 *  are client-generated at enqueue time so drain retries stay idempotent.
 */
export interface ReviewRatePayload {
  review: {
    id: string;
    lang: string;
    lemma: string;
    senseKey: string;
    gloss: string;
    direction: ReviewDirection;
    rating: number;
    /** SV-23: how the reviewer chose this card. */
    selection: ReviewSelection;
    occurredAtMs: number;
    createdAtMs: number;
  };
  encounter: {
    id: string;
    lang: string;
    surface: string;
    reading: null;
    pos: null;
    source: string;
    encounterContext: "review_comprehension" | "review_production";
    gloss: string;
    occurredAtMs: number;
    createdAtMs: number;
  };
}

export interface ReviewRateResponse {
  stored: number;
  maxSeq: number;
}

// ── Recap reel (POST /v2/episodes/{id}/recap) ───────────────────────────

export interface RecapOptions {
  /** Max words in the reel; daemon defaults to 8. */
  limit?: number;
  /** Times each word's line repeats; daemon picks its own default. */
  repeat?: number;
}

export interface RecapResponse {
  recapPath: string;
  words: string[];
  durationMs: number;
}

// ── Annotated lines (GET /v2/episodes/{id}/annotated) ───────────────────

export interface AnnotatedToken {
  /** Account evidence, when supplied by a current cloud analyzer. */
  status?:
    | "known"
    | "studied"
    | "encountered"
    | "new_to_baseline"
    | "no_evidence"
    | null;
  reportable?: boolean;
  /** Raw analyzer components before dictionary compound merging. */
  parts?: { text: string; lemma?: string | null; reading?: string | null }[];
  /** Surface text exactly as it appears in the line. */
  text: string;
  /** Hiragana furigana reading — present only on kanji tokens. */
  reading?: string;
  /** Dictionary form — present only for content words. */
  lemma?: string;
  /** Learning bucket for word-status coloring (content words). */
  bucket?: Bucket;
}

export interface AnnotatedLine {
  index: number;
  tokens: AnnotatedToken[];
  /**
   * Desktop analyzer identities with the Known shield, before compound merging.
   */
  flagLemmas?: string[];
}

export interface AnnotatedResponse {
  lang: string;
  lines: AnnotatedLine[];
}

// ── Dictionary (GET /v2/dict/{lang}/{term}) ─────────────────────────────

export interface DictSense {
  /** Part-of-speech tags for this sense. */
  pos: string[];
  /** English glosses. */
  glosses: string[];
}

export interface DictEntry {
  /** Kanji form(s); empty for kana-only words. */
  kanji: string[];
  /** Kana reading(s). */
  readings: string[];
  senses: DictSense[];
}

export interface DictResponse {
  metadata?: {
    common: boolean;
    frequencyBand: { min: number; max: number; source: string } | null;
    kanjiLevels: { kanji: string; level: number }[];
    levelSource: string;
  };
  lang: string;
  term: string;
  entries: DictEntry[];
}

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

// ── Settings (cloud, LWW: GET /v2/settings, PUT /v2/settings/{key}) ──────

export interface SettingRow {
  value: unknown;
  version: number;
  updatedAtMs: number;
}

export interface SettingsResponse {
  /** Native offline fallback. Never grants permission to upload text. */
  offline?: boolean;
  settings: Record<string, SettingRow>;
}

/** One re-listen episode's resume point (cloud, LWW). `positionMs: 0` is the
 *  "finished — start fresh" tombstone. Mirrors savi-cloud
 *  `PlaybackPositionRow`.
 */
export interface PlaybackPositionRow {
  positionMs: number;
  durationMs: number | null;
  updatedAtMs: number;
}

/**
 * The `audioSync` setting value — roams the Drive-sync config across devices.
 */
export interface AudioSyncSettings {
  enabled: boolean;
  /** User-chosen vault path (nested allowed, e.g. "Learning/Savi"). */
  vaultPath: string;
  /**
   * Drive folder id of the vault leaf, once created (stable across renames).
   */
  vaultFolderId: string | null;
  /** When the one-off fragmented-MP4 migration finished for this connection
   *  (0.30.0), or absent/null if it has not run.
   *
   *  Carried on the Drive connection rather than in a separate key because
   *  that is exactly its scope: connecting a DIFFERENT Drive brings a
   *  different set of files, which have not been migrated. Resetting the
   *  connection therefore resets this, which is the correct behaviour and is
   *  free. */
  fragmentMigratedAtMs?: number | null;
}

// ── Google Drive token broker (GET /v2/drive/status) ────────────────────

export interface DriveStatus {
  connected: boolean;
  /** Present when a completed dance awaits in-app confirmation. */
  pendingConfirmation?: boolean;
  /** The linked Google account (shown at confirm time; null if unknown). */
  googleEmail?: string | null;
  updatedAtMs?: number;
}

// ── Audio sync manifest (daemon: GET /v2/episodes/{id}/sync-manifest) ────

export type SyncFileKind = "audio" | "sidecar" | "subtitles" | "recap";

export interface SyncFileEntry {
  kind: SyncFileKind;
  size: number;
  /** Lowercase hex MD5 — matches Drive's md5Checksum for verification. */
  md5: string;
  sha256?: string;
}

export interface SyncManifest {
  driveSyncEligible?: boolean;
  syncVersion?: string | null;
  episodeId: string;
  /** Durable identity Drive files key on; null for legacy flat ingests. */
  captureId: string | null;
  lang: string | null;
  title: string | null;
  /** A capture session is open right now — don't sync. */
  capturing: boolean;
  /** Newest take's wall-clock time — the quiescence signal. */
  lastTakeAtMs: number | null;
  subtitlesFormat: string | null;
  restoreRevision?: string;
  files: SyncFileEntry[];
}

// ── Engaged learning time (SV-21) ────────────────────────────────────────

/** One session as pushed to the cloud in an `EventBatch`. Mirrors savi-core's
 *  `EngagementSession`; `ActivityKind` lives in `engagementClock.ts` so the
 *  clock file stays a standalone twin of the extension's copy. */
export interface EngagementSessionPayload {
  id: string;
  kind: import("./engagementClock").ActivityKind;
  lang: string;
  source?: string;
  engagedMs: number;
  startedAtMs: number;
  endedAtMs: number;
  tzOffsetMin: number;
  /** SV-30 measured WPM: speech ms + raw tokens of the lines that played in
   *  this block, and the session's gloss environment. Both speech halves or
   *  neither — the server drops a lone half. */
  speakingMs?: number;
  spokenTokenCount?: number;
  glossMode?: "bare" | "glossed";
  createdAtMs: number;
}

/** The `POST /v2/events` batch. Only `sessions` is used from the UI — the
 *  other two streams reach the cloud via the daemon outbox. */
export interface EventBatchPayload {
  encounters?: unknown[];
  actions?: unknown[];
  sessions?: EngagementSessionPayload[];
}

export interface PushResponse {
  stored: number;
  maxSeq: number;
}

/** `GET /v2/posters`. A CDN URL, never image bytes — the browser fetches
 *  straight from TMDB and Savi stays out of the media path. */
export interface PosterResponse {
  posterUrl: string | null;
  backdropUrl: string | null;
  title: string | null;
  year: number | null;
  /** TMDB's id for the match — the join key between a library show and the
   *  show-selector's simulations (the dynamic speech-speed threshold). */
  tmdbId: number | null;
}

// ── Show selector (SV-30) ────────────────────────────────────────────────

/** One hit of `GET /v2/shows/search`. */
export interface ShowSearchResult {
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
}

export interface ShowSearchResponse {
  results: ShowSearchResult[];
}

/** `GET /v2/shows/{tmdbId}/season/{n}`. */
export interface ShowSeasonResponse {
  show: {
    tmdbId: number;
    title: string;
    year: number | null;
    posterUrl: string | null;
    /** TMDB vote_average; null = unrated. */
    rating: number | null;
    genres: string[];
    seasonCount: number;
  };
  season: {
    seasonNumber: number;
    episodes: ShowSeasonEpisode[];
  };
}

export interface ShowSeasonEpisode {
  episodeNumber: number;
  name: string | null;
  /** TMDB frequently omits runtimes — the setup screen substitutes an
   *  editable default. */
  runtimeMinutes: number | null;
}

/** `GET /v2/media/movie/{tmdbId}` (SV-48) — a film's full detail, the movie
 *  counterpart to `ShowSeasonResponse`. TMDB's movie search carries neither
 *  runtime nor genre names, so this round trip always precedes a simulation.
 *  `runtimeMinutes` is just as often missing as an episode's — the setup
 *  screen substitutes the same editable default. */
export interface MediaMovieDetail {
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  rating: number | null;
  genres: string[];
  runtimeMinutes: number | null;
}

export interface LemmaCountPayload {
  lemma: string;
  count: number;
  /** Mid-cue occurrences and how many were capitalized — the server's
   *  evidence for spotting character names (cue-initial capitalization is
   *  just orthography). Pass through untouched. */
  midCueCount?: number;
  midCueUpper?: number;
}

/** One processed episode from `POST /v2/shows/episode-subtitles` or
 *  `/parse-subtitles` — held client-side between the staged fetches and the
 *  final simulate call. */
export interface EpisodeSubtitlesPayload {
  episodeNumber: number;
  lemmaCounts: LemmaCountPayload[];
  /** RAW whitespace tokens (WPM numerator) — deliberately a different count
   *  from the reportable lemmaCounts. */
  tokenCount: number;
  /** Overlap-merged cue time, silences excluded (WPM denominator). */
  speakingMs: number;
  cueCount: number;
  subtitleFileName: string | null;
  /** Where the file came from — the user's cached upload outranks the
   *  provider on fetch. */
  source?: "upload" | "opensubtitles";
}

export interface SimulateEpisodeIn {
  episodeNumber: number;
  /** The FINAL runtime — TMDB's value or the user's edit of a missing one. */
  runtimeMinutes: number;
  tokenCount: number;
  speakingMs: number;
  lemmaCounts: LemmaCountPayload[];
}

/** SV-48: the media-neutral simulate request — was `SimulateShowRequest`.
 *  `seasonNumber` is required for `"tv"` and MUST be omitted entirely for
 *  `"movie"` — the server 400s a movie request that includes one (it would
 *  fork the film's identity and duplicate the watchlist row on re-run). */
export interface SimulateMediaRequest {
  lang: string;
  tmdbId: number;
  mediaType: "tv" | "movie";
  seasonNumber?: number;
  title: string;
  posterUrl?: string | null;
  rating?: number | null;
  genres: string[];
  reviewsPerDay: number;
  viewMinutesPerDay: number;
  /** Watch with inline glossing on (default posture). Changes the learning
   *  dynamics AND how knownRatio reads — the watchlist labels it per row. */
  watchGlossed: boolean;
  episodes: SimulateEpisodeIn[];
}

/** One watchlist row (`GET /v2/shows/simulations`, also served at
 *  `GET /v2/media/simulations` — same handler, same shape). */
export interface ShowSimulationSummary {
  id: string;
  lang: string;
  tmdbId: number;
  /** SV-48: "tv" or "movie". */
  mediaType: "tv" | "movie";
  /** `null` for a film, which has no season. */
  seasonNumber: number | null;
  title: string;
  posterUrl: string | null;
  rating: number | null;
  genres: string[];
  episodeCount: number;
  totalRuntimeMinutes: number;
  /** [0, 1] token-weighted expected un-glossed recall (red < 0.7). */
  knownRatio: number;
  /** Show-attributable gained lemmas per RUNTIME hour — the headline.
   *  Counted after a 60-day reviews-only settle period, net of the
   *  counterfactual. */
  gainPerHour: number;
  gainedCount: number;
  /** New words the show introduces into the review pipeline (no prior
   *  card); `gainedCount` is the subset predicted to mature. */
  seededCount: number;
  /** Raw tokens per minute of merged speaking time. */
  wordsPerMinute: number;
  speakingMs: number;
  tokenCount: number;
  reviewsPerDay: number;
  viewMinutesPerDay: number;
  watchGlossed: boolean;
  simDays: number;
  createdAtMs: number;
}

export interface SimulationsResponse {
  simulations: ShowSimulationSummary[];
}

export interface GainBand {
  /** 1-based 1000-lemma band. */
  band: number;
  /** "1–1000" style. */
  label: string;
  count: number;
}

export interface GainSupersense {
  /** WordNet lexicographer file, e.g. "noun.food". */
  domain: string;
  label: string;
  count: number;
}

/** Full detail (`GET /v2/shows/simulations/{id}` / the simulate response). */
export interface ShowSimulationDetail extends ShowSimulationSummary {
  /** False for languages without frequency data — hide the distribution
   *  panel, while core metrics still stand. */
  distributionAvailable: boolean;
  gainBands: GainBand[];
  gainOffList: number;
  gainSupersenses: GainSupersense[];
}

/** One of the user's own third-party API keys (`/v2/api-keys`). The raw key
 *  comes back to its owner — the extension's subtitle fallback consumes it. */
export interface UserApiKey {
  id: string;
  provider: string;
  /** The raw key when `masked` is false; a server-made hint (`••••3f9a`) when
   *  true. There is no endpoint that reveals a masked key. */
  key: string;
  /** True for LLM providers, whose key the CLOUD spends — so no client is
   *  served by reading it back (SV-10). Replace = add a new one, delete the
   *  old; there is deliberately no edit-in-place. */
  masked: boolean;
  label: string | null;
  /** Which model this key is spent on; `null` = savi's default (SV-10). */
  model: string | null;
  /** 0 = usable; else parked until this UTC instant (quota reset). */
  exhaustedUntilMs: number;
  createdAtMs: number;
}

export interface UserApiKeysResponse {
  keys: UserApiKey[];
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
