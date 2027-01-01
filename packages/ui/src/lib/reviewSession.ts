// SV-20 reviewer session logic — pure functions so the flow (flip, per-sense
// focus progression, hotkeys, payload building) is unit-testable in node
// (repo habit: views stay thin, logic lives here — like playbackTracker.ts).

import type {
  ReviewCard,
  ReviewCardContext,
  ReviewDirection,
  ReviewRatePayload,
  ReviewSelection,
} from "./types";

/** FSRS grades, in hotkey order 1–4. */
export const GRADES = [
  { rating: 1, key: "1", label: "Forgot" },
  { rating: 2, key: "2", label: "Hard" },
  { rating: 3, key: "3", label: "Remembered" },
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
  /** Carried from the card so the rating records HOW it was chosen (SV-23).
   *  Without it the log cannot distinguish the unbiased exploration subsample
   *  from the 90% the scheduler picked using the beliefs under test. */
  selection: ReviewSelection;
}

/** How many other presentations a lapsed sense waits behind before it comes
 *  back. Anki uses a time delay (10 minutes); a session is short enough that
 *  card COUNT is the honest analogue — long enough that you have to retrieve
 *  it rather than echo it, short enough to still be this sitting. */
export const RELEARN_GAP = 5;

/** One thing to show: a card, plus which of its senses to rate this time.
 *
 *  A relearning repeat carries only the sense that was failed — re-asking the
 *  senses you got right would be busywork, and would also re-grade them. */
export interface Presentation {
  cardIndex: number;
  senses: number[];
}

/** The in-flight session.
 *
 *  The QUEUE, not the card array, is the running order: pressing Again
 *  appends a repeat, so the two diverge the moment anything lapses.
 *  `pos === queue.length` ⇒ finished. */
export interface SessionState {
  cards: ReviewCard[];
  /** A saved text set never requests source audio or hosted enrichment. */
  offline?: boolean;
  queue: Presentation[];
  pos: number;
  /** Which entry of the current presentation's `senses` is focused. */
  slot: number;
  flipped: boolean;
  ratings: RatingRecord[];
  /** Undo stack — one snapshot per rating.
   *
   *  This used to be DERIVED: ratings were one-per-sense in order, so their
   *  count fixed the position. Relearning ends that — a lapsed sense is rated
   *  twice and the queue grows as you go, so position is no longer a function
   *  of how many ratings exist. An explicit stack is now the honest way to
   *  invert `rate`, and it is exact where a re-derivation would have to
   *  reconstruct the re-queue decisions to guess. */
  past: Snapshot[];
}

interface Snapshot {
  queue: Presentation[];
  pos: number;
  slot: number;
  ratings: RatingRecord[];
}

export function startSession(cards: ReviewCard[]): SessionState {
  return {
    cards,
    queue: cards.map((card, cardIndex) => ({
      cardIndex,
      senses: card.senses.map((_, i) => i),
    })),
    pos: 0,
    slot: 0,
    flipped: false,
    ratings: [],
    past: [],
  };
}

function presentation(state: SessionState): Presentation | null {
  return state.pos < state.queue.length ? state.queue[state.pos] : null;
}

export function currentCard(state: SessionState): ReviewCard | null {
  const p = presentation(state);
  return p ? (state.cards[p.cardIndex] ?? null) : null;
}

/** The sense indices this presentation asks about, in order. */
export function currentSenses(state: SessionState): number[] {
  return presentation(state)?.senses ?? [];
}

/** Index into `card.senses` of the focused sense — NOT the slot, which
 *  indexes the presentation's own (possibly partial) list. */
export function focusedSenseIndex(state: SessionState): number {
  const p = presentation(state);
  return p?.senses[state.slot] ?? 0;
}

export function isDone(state: SessionState): boolean {
  return state.pos >= state.queue.length;
}

/** How many times the current card has ALREADY been presented this sitting —
 *  the index the example-line rotation advances on.
 *
 *  Derived rather than stored. `requeue` only ever inserts at an index past
 *  `pos` and merges instead of reordering, so this count is stable for as long
 *  as a card is on screen; and `undo`, which restores `queue` and `pos`
 *  wholesale, inverts it for free. A stored counter would need its own field
 *  in `Snapshot` and a second place to keep correct. */
export function viewOrdinal(state: SessionState): number {
  const p = state.queue[state.pos];
  if (!p) return 0;
  let seen = 0;
  for (let i = 0; i < state.pos; i++) {
    if (state.queue[i].cardIndex === p.cardIndex) seen++;
  }
  return seen;
}

/** Every context a card can be prompted with, in server-supplied rotation
 *  order. Falls back to the legacy single `context` for a cloud built against
 *  the older contract. */
export function contextsOf(card: ReviewCard | null): ReviewCardContext[] {
  if (!card) return [];
  if (card.contexts?.length) return card.contexts;
  return card.context ? [card.context] : [];
}

/** Which context to show on view `view` of this card.
 *
 *  Candidates whose source resolved to a line come first: the server cannot
 *  know that `ambient:Spotify` addresses no subtitle, so preferring the ones
 *  that DID resolve is the client's job. When none resolve we fall back to the
 *  unfiltered list — the form is still worth rotating even with no sentence
 *  under it. Order is preserved throughout, since the server already emitted
 *  rotation order; `resolved` is a plain set of source strings so this file
 *  stays free of `encounterLine`/`driveLibrary` imports. */
export function contextForView(
  card: ReviewCard | null,
  view: number,
  resolved: ReadonlySet<string>,
): ReviewCardContext | null {
  const all = contextsOf(card);
  if (all.length === 0) return null;
  const usable = all.filter((c) => c.source && resolved.has(c.source));
  const pool = usable.length > 0 ? usable : all;
  return pool[((view % pool.length) + pool.length) % pool.length] ?? null;
}

/** How many presentations remain, including the current one. Relearning makes
 *  this grow mid-session, which is the honest count to show. */
export function remaining(state: SessionState): number {
  return Math.max(state.queue.length - state.pos, 0);
}

export function flip(state: SessionState): SessionState {
  if (state.flipped || isDone(state)) return state;
  return { ...state, flipped: true, slot: 0 };
}

/** Queue a lapsed sense to come back later this session.
 *
 *  Merges into an existing pending repeat for the same card rather than
 *  stacking two presentations of it — failing two senses of one word should
 *  bring the word back once, asking about both. */
function requeue(
  queue: Presentation[],
  pos: number,
  cardIndex: number,
  sense: number,
): Presentation[] {
  const target = Math.min(pos + 1 + RELEARN_GAP, queue.length);
  const existing = queue.findIndex(
    (p, i) => i > pos && p.cardIndex === cardIndex && !p.senses.includes(sense),
  );
  if (existing !== -1) {
    const merged = queue.slice();
    merged[existing] = {
      ...merged[existing],
      senses: [...merged[existing].senses, sense].sort((a, b) => a - b),
    };
    return merged;
  }
  if (
    queue.some(
      (p, i) =>
        i > pos && p.cardIndex === cardIndex && p.senses.includes(sense),
    )
  ) {
    return queue; // already coming back for exactly this sense
  }
  const next = queue.slice();
  next.splice(target, 0, { cardIndex, senses: [sense] });
  return next;
}

/**
 * Rate the focused sense. Only valid once flipped; focus advances through the
 * presentation's senses, and after the last one the next presentation comes up
 * unflipped.
 *
 * Rating 1 (Again) re-queues that sense for later in this session: a failed
 * retrieval plus feedback is not retrieval practice, and ending a sitting on a
 * word you never successfully produced leaves the gap you sat down to close.
 * The repeat is still recorded — it is a real graded attempt — and costs
 * almost nothing in the scheduler, because FSRS-4.5 gives a same-session
 * re-grade a stability increase of ~1x (see
 * `a_same_session_repeat_barely_moves_stability`).
 *
 * Returns the new state plus the record the caller should enqueue.
 */
export function rate(
  state: SessionState,
  rating: number,
): { state: SessionState; rated: RatingRecord | null } {
  const card = currentCard(state);
  const p = presentation(state);
  if (!card || !p || !state.flipped || rating < 1 || rating > 4) {
    return { state, rated: null };
  }
  const senseIndex = p.senses[state.slot];
  const sense = card.senses[senseIndex];
  if (sense === undefined) return { state, rated: null };

  const rated: RatingRecord = {
    lemma: card.lemma,
    direction: card.direction,
    senseKey: sense.senseKey,
    gloss: sense.gloss,
    rating,
    selection: card.exploration ? "exploration" : "urgency",
  };

  const snapshot: Snapshot = {
    queue: state.queue,
    pos: state.pos,
    slot: state.slot,
    ratings: state.ratings,
  };
  const queue =
    rating === 1
      ? requeue(state.queue, state.pos, p.cardIndex, senseIndex)
      : state.queue;

  const lastSlot = state.slot >= p.senses.length - 1;
  const next: SessionState = lastSlot
    ? { ...state, queue, pos: state.pos + 1, slot: 0, flipped: false }
    : { ...state, queue, slot: state.slot + 1 };

  return {
    state: {
      ...next,
      ratings: [...state.ratings, rated],
      past: [...state.past, snapshot],
    },
    rated,
  };
}

/**
 * Step back to the last thing rated so it can be re-rated.
 *
 * Returns the popped record so the caller can cancel its pending write. This
 * is why the reviewer holds each rating back by one: hard constraint #3 makes
 * events immutable, so the only honest undo is one where nothing wrong was
 * ever appended.
 *
 * Restoring the whole snapshot — queue included — also undoes any relearning
 * repeat that the rating created, which is what "as if it never happened"
 * has to mean once a rating can change the running order.
 *
 * The card comes back FLIPPED. You were looking at the answer when you rated
 * it, and re-hiding it would invite grading a recall you have already been
 * given — which is worse than useless, because the scheduler would believe it.
 */
export function undo(state: SessionState): {
  state: SessionState;
  undone: RatingRecord | null;
} {
  const snapshot = state.past[state.past.length - 1];
  if (!snapshot || state.ratings.length === 0) return { state, undone: null };
  return {
    state: {
      ...state,
      queue: snapshot.queue,
      pos: snapshot.pos,
      slot: snapshot.slot,
      ratings: snapshot.ratings,
      past: state.past.slice(0, -1),
      flipped: true,
    },
    undone: state.ratings[state.ratings.length - 1],
  };
}

/** Map a keydown to a session action. Space/Enter flip; 1–4 rate (flipped). */
export type KeyAction =
  | { type: "flip" }
  | { type: "rate"; rating: number }
  | { type: "undo" }
  | { type: "replay" }
  | { type: "replay-line" };

export function keyAction(state: SessionState, key: string): KeyAction | null {
  // Replay the target-language audio. Bound before the done-check and before
  // the flip/grade branches so it works in every state a card is on screen —
  // hearing a word again is never a decision, so it never competes with one.
  if (key === "p" || key === "P") {
    return isDone(state) ? null : { type: "replay" };
  }

  // `o` speaks the whole example line — the word in the sentence it was heard
  // in. Next to `p` on the keyboard because they are the same gesture at two
  // scales. Whether a line exists (and whether showing it would give away a
  // production answer) is the view's call; this only reports the intent.
  if (key === "o" || key === "O") {
    return isDone(state) ? null : { type: "replay-line" };
  }

  // Left arrow steps back, matching the direction the card stack moves. Works
  // on an unflipped card too — that is exactly when you notice the mis-tap you
  // just made, having already been advanced past it.
  if (key === "ArrowLeft") {
    return state.past.length > 0 ? { type: "undo" } : null;
  }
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
    record.direction === "comprehension"
      ? "review_comprehension"
      : "review_production";
  return {
    review: {
      id: reviewId,
      lang,
      lemma: record.lemma,
      senseKey: record.senseKey,
      gloss: record.gloss,
      direction: record.direction,
      rating: record.rating,
      selection: record.selection,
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
  const n =
    typeof value === "number" && Number.isFinite(value)
      ? Math.round(value)
      : NaN;
  if (Number.isNaN(n)) return DEFAULT_SESSION_SIZE;
  return Math.min(MAX_SESSION_SIZE, Math.max(MIN_SESSION_SIZE, n));
}
