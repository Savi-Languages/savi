// SV-20 reviewer session logic — pure functions so the flow (flip, per-sense
// focus progression, hotkeys, payload building) is unit-testable in node
// (repo habit: views stay thin, logic lives here — like playbackTracker.ts).

import type { ReviewCard, ReviewDirection, ReviewRatePayload } from "./types";

/** FSRS grades, in hotkey order 1–4. */
export const GRADES = [
  { rating: 1, key: "1", label: "Again" },
  { rating: 2, key: "2", label: "Hard" },
  { rating: 3, key: "3", label: "Good" },
  { rating: 4, key: "4", label: "Easy" },
] as const;

export const DEFAULT_SESSION_SIZE = 20;
export const MIN_SESSION_SIZE = 5;
export const MAX_SESSION_SIZE = 100;

export interface RatingRecord {
  lemma: string;
  direction: ReviewDirection;
  senseKey: string;
  gloss: string;
  rating: number;
}

/** The in-flight session. `index === cards.length` ⇒ finished. */
export interface SessionState {
  cards: ReviewCard[];
  index: number;
  flipped: boolean;
  /** Focused sense of the current card (meaningful once flipped). */
  senseIndex: number;
  ratings: RatingRecord[];
}

export function startSession(cards: ReviewCard[]): SessionState {
  return { cards, index: 0, flipped: false, senseIndex: 0, ratings: [] };
}

export function currentCard(state: SessionState): ReviewCard | null {
  return state.index < state.cards.length ? state.cards[state.index] : null;
}

export function isDone(state: SessionState): boolean {
  return state.index >= state.cards.length;
}

export function flip(state: SessionState): SessionState {
  if (state.flipped || isDone(state)) return state;
  return { ...state, flipped: true, senseIndex: 0 };
}

/**
 * Rate the focused sense. Only valid once flipped; focus advances to the next
 * sense, and after the card's last sense the next card comes up unflipped.
 * Returns the new state plus the record the caller should enqueue.
 */
export function rate(
  state: SessionState,
  rating: number,
): { state: SessionState; rated: RatingRecord | null } {
  const card = currentCard(state);
  if (!card || !state.flipped || rating < 1 || rating > 4) {
    return { state, rated: null };
  }
  const sense = card.senses[state.senseIndex];
  if (!sense) return { state, rated: null };

  const rated: RatingRecord = {
    lemma: card.lemma,
    direction: card.direction,
    senseKey: sense.senseKey,
    gloss: sense.gloss,
    rating,
  };
  const lastSense = state.senseIndex >= card.senses.length - 1;
  const next: SessionState = lastSense
    ? { ...state, index: state.index + 1, flipped: false, senseIndex: 0 }
    : { ...state, senseIndex: state.senseIndex + 1 };
  return { state: { ...next, ratings: [...state.ratings, rated] }, rated };
}

/** Map a keydown to a session action. Space/Enter flip; 1–4 rate (flipped). */
export type KeyAction = { type: "flip" } | { type: "rate"; rating: number };

export function keyAction(state: SessionState, key: string): KeyAction | null {
  if (isDone(state)) return null;
  if (!state.flipped) {
    return key === " " || key === "Enter" ? { type: "flip" } : null;
  }
  const grade = GRADES.find((g) => g.key === key);
  if (grade) return { type: "rate", rating: grade.rating };
  // Space on a flipped card rates the focused sense Good — the one-hand
  // fast path for single-sense cards.
  if (key === " ") return { type: "rate", rating: 3 };
  return null;
}

export interface SessionSummary {
  total: number;
  byRating: Record<number, number>;
}

export function summarize(ratings: RatingRecord[]): SessionSummary {
  const byRating: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const r of ratings) byRating[r.rating] = (byRating[r.rating] ?? 0) + 1;
  return { total: ratings.length, byRating };
}

/**
 * Build the queue payload for one rating: the ReviewEvent plus its paired
 * review-context TokenEncounter. IDs and the clock come from the caller so
 * this stays pure (and enqueue-time IDs keep drain retries idempotent).
 */
export function buildRatePayload(
  record: RatingRecord,
  lang: string,
  nowMs: number,
  reviewId: string,
  encounterId: string,
): ReviewRatePayload {
  const context =
    record.direction === "comprehension" ? "review_comprehension" : "review_production";
  return {
    review: {
      id: reviewId,
      lang,
      lemma: record.lemma,
      senseKey: record.senseKey,
      gloss: record.gloss,
      direction: record.direction,
      rating: record.rating,
      occurredAtMs: nowMs,
      createdAtMs: nowMs,
    },
    encounter: {
      id: encounterId,
      lang,
      surface: record.lemma,
      reading: null,
      pos: null,
      source: "review:session",
      encounterContext: context,
      gloss: record.gloss,
      occurredAtMs: nowMs,
      createdAtMs: nowMs,
    },
  };
}

/** Clamp a slider/settings value into the legal session-size range. */
export function clampSessionSize(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : NaN;
  if (Number.isNaN(n)) return DEFAULT_SESSION_SIZE;
  return Math.min(MAX_SESSION_SIZE, Math.max(MIN_SESSION_SIZE, n));
}
