//! SV-20: the modified-FSRS review scheduler (see
//! docs/learning/review-algorithm.md).
//!
//! A pure, recomputable Level-2 projection: replaying (encounters + review
//! events) yields per-card memory state — **nothing scheduled is ever stored**
//! (hard constraint #3). Cards are (lemma, sense_key, direction) pairs; passive
//! encounters apply *confidence-weighted fractional* FSRS updates (bare
//! exposure scaled by retrievability — see docs/learning/review-algorithm.md),
//! explicit reviewer ratings apply the full FSRS-4.5 update.
//!
//! Everything here is deterministic: callers pass `now_ms` and an RNG seed.

mod cards;
mod deck;
mod events;
mod fold;
mod references;
mod scheduling;
mod scoring;
mod session;
mod standings;
mod weights;

pub use cards::{
    apply_glossed_exposure, apply_watch_exposure, recall_probability,
    LemmaCards, SENSE_CAP, UNKNOWN_SENSE,
};

pub use deck::Deck;

pub use events::{
    normalize_sense_key, CardKey, Direction, PairKey, ReviewEvent, Selection,
};

pub use fold::ReviewObservation;

pub use references::{
    rotation_order, EncounterRef, MAX_FORM_REFS, MAX_LINES_PER_FORM,
};

pub use scheduling::{
    apply_expected_review, due_at_ms, expected_post_review_stability,
    retrievability, urgency, PairState, DESIRED_RETENTION, FSRS_WEIGHTS,
    MATURE_STABILITY_DAYS,
};

pub(crate) use scheduling::ImplicitEffect;

pub use scoring::{GainScorer, SessionScoring, REVIEW_HORIZON_DAYS};

pub use session::{
    assemble_session, is_exploration_pick, SessionCard, SessionSense,
    EXPLORATION_SHARE,
};

pub use standings::{
    bucket_standings, is_mature, is_probable_proper_noun, known_lemmas,
    proficiency_map, urgency_histogram, word_standings, BucketStanding,
    UrgencyBin, WordStanding,
};

pub use weights::{DepthWeights, DEPTH_WEIGHT_COUNT};

#[cfg(test)]
use crate::encounter::{EncounterContext, TokenEncounter};

#[cfg(test)]
use fold::is_deliberate_reveal;

#[cfg(test)]
use scheduling::{
    initial_difficulty, initial_stability, lapse_stability, stability_increase,
};

#[cfg(test)]
use scoring::PASSIVE_K_MAX;

#[cfg(test)]
use standings::standing;

#[cfg(test)]
use std::collections::HashMap;

/// One epoch day in milliseconds.
pub(crate) const DAY_MS: i64 = 86_400_000;

/// How long before a rating a `ReviewAudio` encounter counts as that rating's
/// PROMPT rather than as listening exposure (SV-23).
///
/// Measured on the real log: from a card's audio playback to its rating is 1.9
/// s at p10, 4.0 s at p50, 9.4 s at p90, and 160 of 161 land inside a minute.
/// Two minutes is comfortably past the tail while staying far below any gap a
/// deliberate re-listen would sit in.
pub const PROMPT_AUDIO_WINDOW_MS: i64 = 120_000;

/// How long a revealed hover label must stay on screen before the fold reads
/// it as a failed retrieval rather than a twitch of the mouse (2026-08-18).
///
/// The clock the client reports starts when the real label replaces the
/// placeholder, so translation latency is already excluded — this is a
/// threshold on READING time, not on round-trip time.
///
/// It lives here, at Level 2, rather than in the extension: the client records
/// the measured dwell and the projection judges it, so retuning this number is
/// a cloud deploy instead of a browser-extension release. Same division of
/// responsibility as [`plausible_instant`].
pub const HOVER_LAPSE_MIN_DWELL_MS: i64 = 1_000;

/// Earliest instant an event may claim and still be believed: 2020-01-01.
///
/// Not paranoia — a real bug produced 81 of these. The re-listen player sent a
/// line's MEDIA time (`1711` ms = 1.7 s into the episode) where wall-clock was
/// expected, so encounters landed in 1970. FSRS then saw ~20,000 days between
/// that encounter and the next real one, drove retrievability to zero, and
/// applied an enormous stability increase — permanently marking words the user
/// had met a handful of times as Known.
///
/// The write side is fixed, but events are append-only: the bad rows cannot be
/// edited or deleted. Filtering them HERE, in the Level-2 projection, repairs
/// the derived state without touching the log — which is exactly the division
/// of responsibility that makes recomputed-not-stored worth having.
pub const EARLIEST_PLAUSIBLE_MS: i64 = 1_577_836_800_000;

/// Is this instant believable as something that happened to a user?
///
/// Rejects the epoch-adjacent values a media-time-as-timestamp bug produces.
/// Deliberately not an upper bound: a device with a fast clock produces
/// slightly-future events, and `sanitize` already handles those.
pub fn plausible_instant(at_ms: i64) -> bool {
    at_ms >= EARLIEST_PLAUSIBLE_MS
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod delta_fold_tests;

/// SV-26: bucket-ENTRY instants, and the equivalence that lets them replace
/// prefix folds.
///
/// The gains row used to answer "what moved since T?" by replaying the whole
/// log at T and diffing two bucket maps — one full-history fetch per window,
/// the most expensive thing the Words tab did (22.8s of a ~25s response on the
/// founder's deck). Recording WHEN a lemma entered its bucket answers the same
/// question by comparison, for any window rather than four hardcoded ones.
///
/// The load-bearing test here is
/// [`entry_instants_agree_with_replaying_the_prefix`]: it runs the OLD
/// algorithm alongside the new one and demands the same numbers. Everything
/// else pins a specific behaviour that test would only catch in aggregate.
#[cfg(test)]
mod bucket_entry_tests;

/// The meaning-presented discriminator: heard is not understood.
#[cfg(test)]
mod meaning_presented_tests;

#[cfg(test)]
mod sentence_schedule_tests;

/// Grade a sentence's independent retrieval history. This does not touch the
/// word deck or infer knowledge of any component word.
pub fn grade_sentence(
    previous: Option<PairState>,
    rating: u8,
    at_ms: i64,
) -> PairState {
    let mut state =
        previous.unwrap_or_else(|| PairState::seeded_at(at_ms, 0.1));
    state.apply_review(rating.clamp(1, 4), at_ms.max(state.anchor_ms));
    state
}
