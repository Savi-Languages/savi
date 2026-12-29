//! Anki seed import: AnkiConnect JSON in → `anki_seed` `WordEvent`s out.
//!
//! Milestone 1 step 2 (design doc: khalifaibrahim-main-design-20260610): seed
//! the bucket projections from the user's existing Anki collection so that
//! already-studied words land in Known/WordBox instead of polluting the
//! synthesis report as "new".
//!
//! savi-core stays HTTP-free: this module never talks to AnkiConnect. The
//! daemon fetches `notesInfo`/`cardsInfo` JSON over HTTP and feeds the parsed
//! payloads through the pure pipeline here:
//!
//! ```text
//! deserialize → clean word field → skip empties/sentences → lemmatize
//!   → aggregate per-note interval (max over non-suspended cards)
//!   → dedup per lemma (highest interval wins) → WordEvent::anki_seed
//!   → EventStore::insert_word_event
//! ```
//!
//! Re-run semantics (by design): every import run emits FRESH event UUIDs.
//! Cards that matured since the last import flow in as new evidence, and the
//! projection's "latest explicit evidence wins" rule (`vocab::classify`)
//! promotes the lemma to Known. Store-level idempotency (`INSERT OR IGNORE`
//! on the event id) only guards against replaying the *same* outcome, e.g. a
//! retry after a crash mid-apply.

mod fields;
mod intervals;
mod seed;
mod snapshot;

use fields::field_candidates;
pub use fields::{clean_field, looks_like_sentence};
pub use intervals::note_interval_days;
use intervals::note_interval_days_indexed;
pub use seed::{
    apply_seed, build_seed_events, ImportOutcome, ImportReport, ImportSpec,
};
pub use snapshot::{
    build_knowledge_snapshot, KnowledgeEntry, KnowledgeSnapshot,
};

use std::collections::HashMap;

use crate::store::EventStore;

use savi_core::vocab::WordEvent;

// ── AnkiConnect v6 response shapes ───────────────────────────────────────

/// `queue` value marking a suspended card. Other values: 0 = new,
/// 1 = learning, 2 = review, 3 = day-learn — all of those count as active.
pub const QUEUE_SUSPENDED: i64 = -1;

/// The AnkiConnect v6 envelope: exactly one of `result`/`error` is set.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct AnkiConnectResponse<T> {
    pub result: Option<T>,
    pub error: Option<String>,
}

/// Failures surfaced by the AnkiConnect envelope itself (not by HTTP — the
/// daemon owns transport errors).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AnkiConnectError {
    /// AnkiConnect ran the action and reported a failure (e.g. unknown deck).
    #[error("ankiconnect error: {0}")]
    Api(String),
    /// Neither `result` nor `error` was present — malformed envelope.
    #[error("ankiconnect response had neither result nor error")]
    MissingResult,
}

impl<T> AnkiConnectResponse<T> {
    /// Unwrap the envelope: `error` (if set) wins, then `result` is required.
    pub fn into_result(self) -> Result<T, AnkiConnectError> {
        if let Some(msg) = self.error {
            return Err(AnkiConnectError::Api(msg));
        }
        self.result.ok_or(AnkiConnectError::MissingResult)
    }
}

pub type NotesInfoResponse = AnkiConnectResponse<Vec<NoteInfo>>;

pub type CardsInfoResponse = AnkiConnectResponse<Vec<CardInfo>>;

/// One element of a `notesInfo` result.
///
/// Every field is `#[serde(default)]` on purpose: AnkiConnect returns an
/// empty object `{}` for notes deleted between `findNotes` and `notesInfo`.
/// Defaulting lets such placeholders deserialize and flow through the
/// `skipped_empty` path instead of failing the whole import.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    #[serde(default)]
    pub note_id: i64,
    #[serde(default)]
    pub model_name: String,
    /// Field name → content, e.g. `"Word" → { value, order }`.
    #[serde(default)]
    pub fields: HashMap<String, NoteField>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Card ids belonging to this note; joined against `CardInfo::card_id`.
    #[serde(default)]
    pub cards: Vec<i64>,
}

/// One named field of a note.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteField {
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub order: i64,
}

/// One element of a `cardsInfo` result (only the fields the import needs;
/// serde ignores the rest of AnkiConnect's payload).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInfo {
    #[serde(default)]
    pub card_id: i64,
    /// Owning note id (mirror of `NoteInfo::cards`).
    #[serde(default)]
    pub note: i64,
    /// Interval in DAYS for review cards. Anki stores learning-step
    /// intervals as NEGATIVE seconds — the import clamps negatives to 0.
    #[serde(default)]
    pub interval: i64,
    /// Scheduler queue; see [`QUEUE_SUSPENDED`].
    #[serde(default)]
    pub queue: i64,
    /// Number of completed reviews. Used by the read-only knowledge export;
    /// older fixtures omit it and deserialize as zero.
    #[serde(default)]
    pub reps: i64,
}

#[cfg(test)]
mod tests;
