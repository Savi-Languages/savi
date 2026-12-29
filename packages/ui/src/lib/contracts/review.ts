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
