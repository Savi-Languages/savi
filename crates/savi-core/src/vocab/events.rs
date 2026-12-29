use crate::event::now_ms;

/// Anki interval (days) at or above which a card counts as known.
pub const MATURE_INTERVAL_DAYS: i64 = 21;

/// Canonical kind strings are snake_case in JSON, SQLite, and the TS mirror.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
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

    pub fn anki_seed(
        lang: &str,
        lemma: &str,
        interval_days: i64,
        deck: &str,
    ) -> Self {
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
                matches!(self.interval_days,
                     Some(d) if d >= MATURE_INTERVAL_DAYS)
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
