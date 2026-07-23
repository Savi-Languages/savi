//! The Level-1 / Level-2 event split (restructure 2026-06).
//!
//! Two append-only, client-UUID source streams replace the old single
//! `WordEvent` log:
//!
//! - [`TokenEncounter`] — **Level 1**, daemon-only output: one *surface*-token
//!   encounter, NOT lemmatized. For the ambient path it is deliberately
//!   decontextualized (no coherent transcript leaves the device). This is the
//!   high-volume stream that syncs to the cloud.
//! - [`LearningAction`] — deliberate or imported, already lemma-resolved:
//!   flag, mine, Anki seed, mark-known.
//!
//! **Lemmatization is Level 2, never stored here.** Surface → lemma is a
//! recomputable derivation (see [`crate::vocab`]), so improving an analyzer
//! re-derives lemmas without re-capturing or mutating events (constraint #3).
//!
//! `user_id` / `device_id` / server `seq` are sync-layer columns added by the
//! store, not part of the portable payload — these structs are exactly what
//! crosses the wire, identical on the daemon (SQLite) and the cloud (Postgres).

use crate::event::now_ms;
use crate::vocab::MATURE_INTERVAL_DAYS;

/// Level-1 raw output: a single surface-token encounter.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenEncounter {
    pub id: String,
    /// BCP-47-ish language code, e.g. "ja", "es".
    pub lang: String,
    /// The surface form as captured (e.g. "話した"). NOT lemmatized — Level 2
    /// owns surface → lemma.
    pub surface: String,
    /// Optional analyzer hint captured at Level 1 (e.g. a JP reading). Never
    /// authoritative; Level-2 lemmatization decides the lemma.
    pub reading: Option<String>,
    /// Optional POS hint from the capture-time tokenizer (noise filtering).
    pub pos: Option<String>,
    /// Provenance, e.g. "ambient:Spotify" or "episode:<id>:line:<n>". The
    /// heard-vs-read modality is a property of the source, not a separate kind.
    pub source: Option<String>,
    /// Whether an inline gloss (translation label) was displayed for this
    /// token at encounter time (SV-12/13 watching UX). Aided exposure is a
    /// different learning signal than bare exposure — Level 2 may weigh it
    /// differently. Always false for heard/ambient encounters. `default` so
    /// pre-gloss events (and old daemons) deserialize as un-glossed.
    #[serde(default)]
    pub glossed: bool,
    /// When the token was encountered (playback/heard time).
    pub occurred_at_ms: i64,
    pub created_at_ms: i64,
}

impl TokenEncounter {
    pub fn new(lang: &str, surface: &str, source: Option<String>) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            lang: lang.into(),
            surface: surface.into(),
            reading: None,
            pos: None,
            source,
            glossed: false,
            occurred_at_ms: now,
            created_at_ms: now,
        }
    }
}

/// Deliberate / imported word-level evidence. Exposures are NOT actions —
/// they live in [`TokenEncounter`]. Canonical strings are snake_case across
/// JSON, SQLite, Postgres, and the TS mirror.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    /// Explicit not-known: the user mined this lemma to a card.
    Mined,
    /// Explicit not-known: the user flagged a line containing this lemma.
    Flagged,
    /// Evidence imported from the user's Anki collection (see `interval_days`).
    AnkiSeed,
    /// Explicit known: one-tap "I know this" dismiss in the synthesis report.
    MarkedKnown,
}

impl ActionKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ActionKind::Mined => "mined",
            ActionKind::Flagged => "flagged",
            ActionKind::AnkiSeed => "anki_seed",
            ActionKind::MarkedKnown => "marked_known",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "mined" => ActionKind::Mined,
            "flagged" => ActionKind::Flagged,
            "anki_seed" => ActionKind::AnkiSeed,
            "marked_known" => ActionKind::MarkedKnown,
            _ => return None,
        })
    }
}

/// Append-only, immutable, lemma-resolved evidence. Corrections are new events.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningAction {
    pub id: String,
    pub kind: ActionKind,
    pub lang: String,
    /// Dictionary form the user acted on (stable across re-lemmatization of
    /// encounters; the user tapped a displayed lemma).
    pub lemma: String,
    pub pos: Option<String>,
    /// Provenance, e.g. "episode:<id>:line:<n>" or "anki:<deck>".
    pub source: Option<String>,
    /// Anki card interval in days; only meaningful for `AnkiSeed`.
    pub interval_days: Option<i64>,
    pub occurred_at_ms: i64,
    pub created_at_ms: i64,
}

impl LearningAction {
    fn base(kind: ActionKind, lang: &str, lemma: &str) -> Self {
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

    pub fn mined(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut a = Self::base(ActionKind::Mined, lang, lemma);
        a.source = source;
        a
    }

    pub fn flagged(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut a = Self::base(ActionKind::Flagged, lang, lemma);
        a.source = source;
        a
    }

    pub fn anki_seed(lang: &str, lemma: &str, interval_days: i64, deck: &str) -> Self {
        let mut a = Self::base(ActionKind::AnkiSeed, lang, lemma);
        a.interval_days = Some(interval_days);
        a.source = Some(format!("anki:{deck}"));
        a
    }

    pub fn marked_known(lang: &str, lemma: &str) -> Self {
        Self::base(ActionKind::MarkedKnown, lang, lemma)
    }

    /// Known-evidence: mature Anki seed or explicit marked-known.
    pub fn is_known_evidence(&self) -> bool {
        match self.kind {
            ActionKind::MarkedKnown => true,
            ActionKind::AnkiSeed => {
                matches!(self.interval_days, Some(d) if d >= MATURE_INTERVAL_DAYS)
            }
            _ => false,
        }
    }

    /// Box-evidence: explicit not-known (flag/mine) or young/suspended Anki.
    pub fn is_box_evidence(&self) -> bool {
        match self.kind {
            ActionKind::Flagged | ActionKind::Mined => true,
            ActionKind::AnkiSeed => !self.is_known_evidence(),
            ActionKind::MarkedKnown => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encounter_glossed_defaults_false_and_pre_gloss_json_deserializes() {
        let e = TokenEncounter::new("es", "gato", None);
        assert!(!e.glossed);

        // Wire compat: events serialized before the field existed (old
        // daemons, historical rows) must deserialize as un-glossed.
        let old_json = r#"{
            "id": "u1", "lang": "es", "surface": "gato",
            "reading": null, "pos": null, "source": null,
            "occurredAtMs": 1, "createdAtMs": 1
        }"#;
        let parsed: TokenEncounter = serde_json::from_str(old_json).unwrap();
        assert!(!parsed.glossed);

        // And the new field round-trips.
        let mut glossed = TokenEncounter::new("es", "gato", None);
        glossed.glossed = true;
        let round: TokenEncounter =
            serde_json::from_str(&serde_json::to_string(&glossed).unwrap()).unwrap();
        assert!(round.glossed);
    }

    #[test]
    fn action_kind_strings_round_trip() {
        for kind in [
            ActionKind::Mined,
            ActionKind::Flagged,
            ActionKind::AnkiSeed,
            ActionKind::MarkedKnown,
        ] {
            assert_eq!(ActionKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(ActionKind::parse("heard"), None);
        assert_eq!(ActionKind::parse("nope"), None);
    }

    #[test]
    fn serde_action_matches_db_strings() {
        let a = LearningAction::anki_seed("ja", "黙秘", 30, "Mining");
        let json = serde_json::to_string(&a).unwrap();
        assert!(json.contains("\"anki_seed\""), "json was: {json}");
        assert!(json.contains("\"intervalDays\":30"), "json was: {json}");
    }

    #[test]
    fn encounter_carries_surface_not_lemma() {
        let e = TokenEncounter::new("ja", "話した", Some("ambient:Spotify".into()));
        let json = serde_json::to_string(&e).unwrap();
        assert!(json.contains("\"surface\":\"話した\""), "json was: {json}");
        assert!(json.contains("\"occurredAtMs\""), "json was: {json}");
    }

    #[test]
    fn evidence_classes_are_disjoint_per_action() {
        let mature = LearningAction::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS, "Mining");
        assert!(mature.is_known_evidence() && !mature.is_box_evidence());

        let young = LearningAction::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS - 1, "Mining");
        assert!(!young.is_known_evidence() && young.is_box_evidence());

        let flag = LearningAction::flagged("ja", "承認", None);
        assert!(flag.is_box_evidence() && !flag.is_known_evidence());

        let known = LearningAction::marked_known("ja", "承認");
        assert!(known.is_known_evidence() && !known.is_box_evidence());
    }
}
