//! Word-level evidence events and bucket projections.
//!
//! Like `LearningEvent`, `WordEvent`s are append-only with client-generated
//! UUIDs. Buckets are never stored — they are COMPUTED from the event log,
//! so two users' devices converge without sync conflicts.
//!
//! Bucket semantics (design doc: docs/immersion-loop-design.md):
//! - `New` ("bucket"): exactly one exposure, no explicit evidence yet
//! - `WordBox`: seen-but-not-known — 2+ exposures, or explicit
//!   flagged/mined, or young/suspended Anki evidence
//! - `Known`: invisible to reports — mature Anki seed or one-tap
//!   marked-known
//!
//! Precedence: the LATEST explicit evidence wins. Known-evidence shields a
//! lemma from exposure counting; a LATER flagged/mined re-demotes it.

use crate::event::now_ms;

/// Anki interval (days) at or above which a card counts as known.
pub const MATURE_INTERVAL_DAYS: i64 = 21;

/// A word-box lemma heard on at least this many DISTINCT days becomes a
/// graduation candidate (M3). Candidacy only surfaces a one-tap confirm in
/// the UI — nothing graduates automatically; `marked_known` stays the only
/// non-Anki path into Known.
pub const GRADUATION_EXPOSURE_DAYS: u64 = 5;

/// Canonical kind strings are snake_case in JSON, SQLite, and the TS mirror.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WordEventKind {
    /// Exposure: the lemma played in a line the user actually heard.
    Heard,
    /// Exposure: reserved for a future reading surface; nothing emits it yet.
    Read,
    /// Explicit not-known: the user mined this lemma to a card.
    Mined,
    /// Explicit not-known: the user flagged a line containing this lemma.
    Flagged,
    /// Evidence imported from the user's Anki collection (see `interval_days`).
    AnkiSeed,
    /// Explicit known: one-tap "I know this" dismiss in the synthesis report.
    MarkedKnown,
}

impl WordEventKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            WordEventKind::Heard => "heard",
            WordEventKind::Read => "read",
            WordEventKind::Mined => "mined",
            WordEventKind::Flagged => "flagged",
            WordEventKind::AnkiSeed => "anki_seed",
            WordEventKind::MarkedKnown => "marked_known",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "heard" => WordEventKind::Heard,
            "read" => WordEventKind::Read,
            "mined" => WordEventKind::Mined,
            "flagged" => WordEventKind::Flagged,
            "anki_seed" => WordEventKind::AnkiSeed,
            "marked_known" => WordEventKind::MarkedKnown,
            _ => return None,
        })
    }
}

/// Append-only, immutable word-level evidence. Corrections are new events.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordEvent {
    pub id: String,
    pub kind: WordEventKind,
    /// BCP-47-ish language code, e.g. "ja", "es".
    pub lang: String,
    /// Dictionary form produced by the per-language analyzer.
    pub lemma: String,
    /// Analyzer POS tag, kept for the synthesis noise policy and debugging.
    pub pos: Option<String>,
    /// Provenance, e.g. "episode:<id>:line:<n>" or "anki:<deck>".
    pub source: Option<String>,
    /// Anki card interval in days; only meaningful for `AnkiSeed` events.
    /// `None` or `< MATURE_INTERVAL_DAYS` means learning/suspended → word box.
    pub interval_days: Option<i64>,
    /// When the evidence happened (playback time, import time).
    pub occurred_at_ms: i64,
    pub created_at_ms: i64,
}

impl WordEvent {
    fn base(kind: WordEventKind, lang: &str, lemma: &str) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            lang: lang.into(),
            lemma: lemma.into(),
            pos: None,
            source: None,
            interval_days: None,
            occurred_at_ms: now,
            created_at_ms: now,
        }
    }

    pub fn heard(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut ev = Self::base(WordEventKind::Heard, lang, lemma);
        ev.source = source;
        ev
    }

    pub fn mined(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut ev = Self::base(WordEventKind::Mined, lang, lemma);
        ev.source = source;
        ev
    }

    pub fn flagged(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut ev = Self::base(WordEventKind::Flagged, lang, lemma);
        ev.source = source;
        ev
    }

    pub fn anki_seed(lang: &str, lemma: &str, interval_days: i64, deck: &str) -> Self {
        let mut ev = Self::base(WordEventKind::AnkiSeed, lang, lemma);
        ev.interval_days = Some(interval_days);
        ev.source = Some(format!("anki:{deck}"));
        ev
    }

    pub fn marked_known(lang: &str, lemma: &str) -> Self {
        Self::base(WordEventKind::MarkedKnown, lang, lemma)
    }

    /// Known-evidence: mature Anki seed or explicit marked-known.
    pub fn is_known_evidence(&self) -> bool {
        match self.kind {
            WordEventKind::MarkedKnown => true,
            WordEventKind::AnkiSeed => {
                matches!(self.interval_days, Some(d) if d >= MATURE_INTERVAL_DAYS)
            }
            _ => false,
        }
    }

    /// Box-evidence: explicit not-known (flag/mine) or young/suspended Anki.
    pub fn is_box_evidence(&self) -> bool {
        match self.kind {
            WordEventKind::Flagged | WordEventKind::Mined => true,
            WordEventKind::AnkiSeed => !self.is_known_evidence(),
            _ => false,
        }
    }

    /// Exposure: passive encounters that drive New → WordBox counting.
    pub fn is_exposure(&self) -> bool {
        matches!(self.kind, WordEventKind::Heard | WordEventKind::Read)
    }
}

/// Computed word state. `None` from a projection means untracked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Bucket {
    /// First encounter — Khalifa's "bucket".
    New,
    /// Seen but not known — the "word box".
    WordBox,
    /// Invisible: never shown in reports.
    Known,
}

/// Pure projection rule over per-lemma aggregates. The store computes the
/// aggregates in SQL and delegates the decision here so the rule is testable
/// without a database and reusable by the report query.
///
/// - `latest_known_at_ms` / `latest_box_at_ms`: max `occurred_at_ms` of
///   known-/box-evidence for the lemma, if any.
/// - `exposures`: count of exposure events.
pub fn classify(
    latest_known_at_ms: Option<i64>,
    latest_box_at_ms: Option<i64>,
    exposures: u64,
) -> Option<Bucket> {
    match (latest_known_at_ms, latest_box_at_ms) {
        // Latest explicit evidence wins; ties go to Known (the user's last
        // deliberate signal is at the same instant — be generous).
        (Some(k), Some(b)) => Some(if k >= b { Bucket::Known } else { Bucket::WordBox }),
        (Some(_), None) => Some(Bucket::Known),
        (None, Some(_)) => Some(Bucket::WordBox),
        (None, None) => match exposures {
            0 => None,
            1 => Some(Bucket::New),
            _ => Some(Bucket::WordBox),
        },
    }
}

/// One row in the synthesis report.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LemmaSummary {
    pub lemma: String,
    pub exposures: u64,
    /// Distinct days with exposure events — the "spaced" in spaced
    /// exposures. Same-day repeats count once.
    pub exposure_days: u64,
    pub last_seen_ms: i64,
    /// Word-box only: heard on ≥ GRADUATION_EXPOSURE_DAYS distinct days —
    /// show the one-tap graduate confirm.
    pub graduation_candidate: bool,
}

/// Bucket + word-box lemmas for a language. Known is excluded by definition.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketReport {
    pub new: Vec<LemmaSummary>,
    pub word_box: Vec<LemmaSummary>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_strings_round_trip() {
        for kind in [
            WordEventKind::Heard,
            WordEventKind::Read,
            WordEventKind::Mined,
            WordEventKind::Flagged,
            WordEventKind::AnkiSeed,
            WordEventKind::MarkedKnown,
        ] {
            assert_eq!(WordEventKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(WordEventKind::parse("nope"), None);
    }

    #[test]
    fn serde_kind_matches_db_strings() {
        // The JSON wire format and the SQLite column must use the same
        // canonical strings, or the TS mirror drifts from the DB.
        let ev = WordEvent::anki_seed("ja", "黙秘", 30, "Mining");
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.contains("\"anki_seed\""), "json was: {json}");
        assert!(json.contains("\"intervalDays\":30"), "json was: {json}");
    }

    #[test]
    fn evidence_classes_are_disjoint_per_event() {
        let mature = WordEvent::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS, "Mining");
        assert!(mature.is_known_evidence() && !mature.is_box_evidence());

        let young = WordEvent::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS - 1, "Mining");
        assert!(!young.is_known_evidence() && young.is_box_evidence());

        let heard = WordEvent::heard("ja", "承認", None);
        assert!(heard.is_exposure() && !heard.is_known_evidence() && !heard.is_box_evidence());
    }

    #[test]
    fn classify_untracked_then_new_then_word_box() {
        assert_eq!(classify(None, None, 0), None);
        assert_eq!(classify(None, None, 1), Some(Bucket::New));
        assert_eq!(classify(None, None, 2), Some(Bucket::WordBox));
        assert_eq!(classify(None, None, 9), Some(Bucket::WordBox));
    }

    #[test]
    fn classify_explicit_evidence_beats_exposures() {
        // Known shields from any exposure count.
        assert_eq!(classify(Some(100), None, 50), Some(Bucket::Known));
        // Box evidence beats exposure counting too.
        assert_eq!(classify(None, Some(100), 1), Some(Bucket::WordBox));
    }

    #[test]
    fn classify_latest_explicit_evidence_wins() {
        // marked_known after a flag → Known.
        assert_eq!(classify(Some(200), Some(100), 0), Some(Bucket::Known));
        // a LATER flag re-demotes Known → WordBox.
        assert_eq!(classify(Some(100), Some(200), 0), Some(Bucket::WordBox));
        // tie goes to Known.
        assert_eq!(classify(Some(100), Some(100), 0), Some(Bucket::Known));
    }
}
