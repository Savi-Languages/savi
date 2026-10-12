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
  "heard" | "read" | "mined" | "flagged" | "anki_seed" | "marked_known";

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
  /** How the token was encountered w.r.t. translation aid (SV-12/13):
   *  "bare" = unaided (a retrieval opportunity), "glossed" = inline label
   *  shown unprompted (passive), "hover_glossed" = revealed on demand
   *  (active lookup), "review_comprehension" / "review_production" = an
   *  SV-20 reviewer flashcard interaction (deepest), "review_audio" = the
   *  card's word PLAYED aloud (heard rather than shown), "line_incidental" =
   *  a word that merely co-occurred in a played example line. Absent in
   *  pre-gloss events (Rust default: bare). */
  encounterContext?: EncounterContext;
  /** SV-20: the translation label that was on screen for this token
   *  (glossed/hover/review contexts). Absent/null for bare encounters and
   *  pre-SV-20 history. */
  gloss?: string | null;
  /** How long the revealed hover label stayed on screen (ms) — the LONGEST
   *  single continuous reveal, not the sum of flicks. Only meaningful for
   *  "hover_glossed". The clock starts when the real label replaces the
   *  placeholder, so translation wait time is excluded.
   *
   *  Absent means no qualifying dwell is claimed: pre-2026-08 history, a
   *  client too old to measure it, or a reveal the user mined from. Level 2
   *  reads a dwell past 1000ms as a partial "Again" and leaves everything
   *  else on the older reinforcement treatment. */
  hoverDwellMs?: number | null;
  occurredAtMs: number;
  createdAtMs: number;
}

/** Mirror of savi-core's EncounterContext (snake_case canonical strings). */
export type EncounterContext =
  | "bare"
  | "glossed"
  | "hover_glossed"
  | "review_comprehension"
  | "review_production"
  | "review_audio"
  | "line_incidental";

export type ActionKind =
  | "mined"
  | "flagged"
  | "anki_seed"
  | "marked_known"
  | "target_accepted"
  | "target_dismissed_known"
  | "target_dismissed_not_this";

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

// ── Engaged time (SV-21; engagement.rs) ─────────────────────────────────
// The third source stream. Neither stream above can express duration: an
// encounter is an instant, and attentive listening that turns up no new
// vocabulary emits nothing at all.

/** What the user was doing — and so how deeply they were processing the
 *  language. Ordered shallowest-last (the depth ladder). */
export type ActivityKind =
  /** Deliberate retrieval practice — an SRS card session. */
  | "flashcard"
  /** A situation-practice scene (SV-10): deliberate, with PRODUCTION and a
   *  conversational partner. Below flashcard on the ladder (cued, forgiving,
   *  half comprehension), above watch (the learner has to answer). */
  | "chat"
  /** Subtitled video, tab visible AND focused. Also a PAUSED video the user is
   *  actively working on (hovering a word for a gloss) — that is studying. */
  | "watch"
  /** The Savi condensed-episode player. */
  | "relisten"
  /** Video playing while the tab is hidden/unfocused — only the audio reaches
   *  them, so the depth is not comparable to "watch". */
  | "listen"
  /** Incidental exposure via the OS audio tap. */
  | "ambient";

/** One contiguous block of actively-engaged time.
 *
 *  Emitted in chunks of at most 5 minutes: ingest is idempotent on the UUID, so
 *  a re-send carrying a larger total would be silently dropped — sessions are
 *  never revised, only summed. */
export interface EngagementSession {
  id: string;
  kind: ActivityKind;
  lang: string;
  /** The orthogonal *method* axis, where `kind` is the *depth* axis:
   *  "watch:<episodeId>" | "relisten:<episodeId>" | "flashcard:<sessionId>" |
   *  "ambient:<bundleId>". */
  source: string | null;
  /** ACCRUED engaged time, not the wall span. */
  engagedMs: number;
  /** Epoch ms (UTC) of the first accrual — the attribution anchor. */
  startedAtMs: number;
  /** Epoch ms (UTC) of the last accrual. */
  endedAtMs: number;
  /** The device's UTC offset in MINUTES EAST of UTC at capture time
   *  (`-new Date().getTimezoneOffset()`; -180 in Buenos Aires). Lets a client
   *  attribute a session to the local day it actually happened on, so moving
   *  timezones never re-buckets history. Absent on older clients (default 0).
   */
  tzOffsetMin?: number;
  /** SV-30 measured WPM: overlap-merged ms of actual SPEECH the user was
   *  exposed to in this block — distinct from engagedMs, which also credits
   *  thinking pauses. Both-or-neither with spokenTokenCount (the server drops
   *  a lone half); absent when the emitter can't measure. */
  speakingMs?: number;
  /** Raw whitespace tokens of that speech (the show-simulation convention). */
  spokenTokenCount?: number;
  /** The gloss environment the session ran under. Session-level: within a
   *  glossed watch, individual tokens still split by the recall threshold —
   *  this records the mode, not any token's outcome. Absent where the axis is
   *  meaningless (ambient, flashcard). */
  glossMode?: GlossMode;
  createdAtMs: number;
}

/** Mirrors savi-core's `GlossMode` (snake_case canon). */
export type GlossMode = "bare" | "glossed";

/** One kind's speech-exposure sums; measured WPM = tokens / (ms / 60000).
 *  Mirrors savi-core's `SpeechTotal`. */
export interface SpeechTotal {
  speakingMs: number;
  spokenTokenCount: number;
}

/** Speech-exposure totals per activity kind (SV-30 measured WPM). A zero sum
 *  means "no data" — sessions without stats contribute nothing — and must
 *  never be read as 0 WPM. Mirrors savi-core's `SpeechByKind`. */
export interface SpeechByKind {
  flashcard: SpeechTotal;
  chat: SpeechTotal;
  watch: SpeechTotal;
  relisten: SpeechTotal;
  listen: SpeechTotal;
  ambient: SpeechTotal;
}

// ── Level-2 engagement projections ──────────────────────────────────────
// The server does UTC only: no date strings, no calendar arithmetic. Clients
// cut local days out of these buckets with a real IANA timezone.

/** Engaged ms for one (bucket,
   kind) pair. Sparse — empty buckets are absent. */
export interface EngagementBucket {
  /** Epoch ms (UTC) of the bucket start; a multiple of the bucket width. */
  bucketStartMs: number;
  kind: ActivityKind;
  engagedMs: number;
}

/** Totals per kind. Explicit fields, not a map, so adding a sixth ActivityKind
 *  is a compile error here rather than a silently-missing zero in a chart. */
export interface EngagementByKind {
  flashcardMs: number;
  chatMs: number;
  watchMs: number;
  relistenMs: number;
  listenMs: number;
  ambientMs: number;
}

export interface SourceTotal {
  source: string;
  kind: ActivityKind;
  engagedMs: number;
}

// ── Sync wire types (sync.rs) ───────────────────────────────────────────
// Push-only: a client POSTs a batch (idempotent on the client UUID). There is
// no pull and no cursor — clients read derived state (Level-2) from the cloud.
// The desktop drains the daemon's outbox (`GET /v2/outbox` → `EventBatch`) and
// pushes it to the cloud itself.

// ── Reviewer events (review.rs, SV-20) ──────────────────────────────────

/** Card direction: comprehension = target→known, production = known→target. */
export type ReviewDirection = "comprehension" | "production";

/** An explicit reviewer rating — the third append-only event stream. */
export interface ReviewEvent {
  id: string;
  lang: string;
  /** Dictionary form reviewed (analyzer lemma). */
  lemma: string;
  /** Normalized sense key of the shown label (lowercase, trimmed, one
   *  leading "to/a/an/the" stripped — mirror of normalize_sense_key). */
  senseKey: string;
  /** The known-language label exactly as shown on the card. */
  gloss: string;
  direction: ReviewDirection;
  /** FSRS grade: 1=Again, 2=Hard, 3=Good, 4=Easy. */
  rating: number;
  /** How the reviewer surfaced this card (SV-23). `"urgency"` = ranked to the
   *  top by the model being validated; `"exploration"` = drawn uniformly,
   *  independent of what the model believes. Omitted by clients that do not
   *  send it, and absent on every rating predating the field — which reads as
   *  "unknown", NOT as "urgency". */
  selection?: ReviewSelection;
  occurredAtMs: number;
  createdAtMs: number;
}

/** Mirror of savi_core::review::Selection. */
export type ReviewSelection = "urgency" | "exploration";

export interface EventBatch {
  encounters: TokenEncounter[];
  actions: LearningAction[];
  /** Engaged-time blocks. Optional on the wire: every array defaults, so the
   *  three streams version independently. */
  sessions?: EngagementSession[];
  /** SV-20 reviewer ratings; optional so pre-SV-20 payloads stay valid. */
  reviews?: ReviewEvent[];
}

export interface PushResponse {
  stored: number;
  maxSeq: number;
}
