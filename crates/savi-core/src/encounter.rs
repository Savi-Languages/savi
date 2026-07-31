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
    /// How the token was encountered w.r.t. translation aid (SV-12/13
    /// watching UX): active retrieval vs assisted. `default` so pre-gloss
    /// events (and old daemons) deserialize as [`EncounterContext::Bare`].
    #[serde(default)]
    pub encounter_context: EncounterContext,
    /// The translation label that was on screen for this token, when the
    /// context is glossed/hover-glossed (SV-20). This is what links a
    /// target-language word to the known-language sense the user actually
    /// saw — the review scheduler keys sense pairs off it. `None` for bare
    /// encounters and all pre-SV-20 history.
    #[serde(default)]
    pub gloss: Option<String>,
    /// When the token was encountered (playback/heard time).
    pub occurred_at_ms: i64,
    pub created_at_ms: i64,
}

/// The aid situation at encounter time — the active-retrieval vs low-effort
/// spectrum a Level-2 weighting can lean on. Canonical strings are snake_case
/// across JSON, SQLite, Postgres, and the TS mirror (like [`ActionKind`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EncounterContext {
    /// No translation aid was on screen — the user processed the token
    /// unaided (a retrieval opportunity). Always the case for heard/ambient
    /// encounters and all pre-gloss history.
    #[default]
    Bare,
    /// An inline gloss label was displayed unprompted — low-effort passive
    /// exposure (the translation was handed over).
    Glossed,
    /// The user revealed the gloss on demand (hover) — an attempted retrieval
    /// followed by a lookup; active engagement, failed or unsure recall.
    HoverGlossed,
    /// The token was the prompt of a comprehension-mode flashcard (target →
    /// known language) in the SV-20 reviewer. Deeper than hover-gloss.
    ReviewComprehension,
    /// The token was the answer of a production-mode flashcard (known →
    /// target language) in the SV-20 reviewer. The deepest encounter kind.
    ReviewProduction,
    /// The card's own word was PLAYED as audio during a review — the automatic
    /// read-out, or a replay the user asked for.
    ///
    /// Distinct from the two review contexts above, which record that the word
    /// was *shown*. This records that it was *heard*, and for a listening-first
    /// product those are different events with different value. One per play,
    /// deliberately not deduplicated: massed repetition is discounted at Level
    /// 2 (retrievability is ~1 straight after the first play, so the stability
    /// gain collapses), and collapsing it at Level 1 would destroy information
    /// the log can never recover.
    ReviewAudio,
    /// The token merely CO-OCCURRED in an example line the user played — it is
    /// not what the card is about.
    ///
    /// Real exposure, and the only record these words get from a review, but
    /// shallower than everything above by construction: attention was on the
    /// card's word, and these arrived alongside it. Weighted accordingly.
    LineIncidental,
}

impl EncounterContext {
    pub fn as_str(&self) -> &'static str {
        match self {
            EncounterContext::Bare => "bare",
            EncounterContext::Glossed => "glossed",
            EncounterContext::HoverGlossed => "hover_glossed",
            EncounterContext::ReviewComprehension => "review_comprehension",
            EncounterContext::ReviewProduction => "review_production",
            EncounterContext::ReviewAudio => "review_audio",
            EncounterContext::LineIncidental => "line_incidental",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "bare" => EncounterContext::Bare,
            "glossed" => EncounterContext::Glossed,
            "hover_glossed" => EncounterContext::HoverGlossed,
            "review_audio" => EncounterContext::ReviewAudio,
            "line_incidental" => EncounterContext::LineIncidental,
            "review_comprehension" => EncounterContext::ReviewComprehension,
            "review_production" => EncounterContext::ReviewProduction,
            _ => return None,
        })
    }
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
            encounter_context: EncounterContext::Bare,
            gloss: None,
            occurred_at_ms: now,
            created_at_ms: now,
        }
    }
}

/// Chain window for [`collapse_watch_bursts`]: same-line watch reports whose
/// instants are closer than this continue one burst. Pre-SV-28 extensions
/// reported a shown line once per 100 ms poll tick (twice per line while
/// playing; 10 Hz for as long as playback sat paused inside the line's start
/// window), so bursts are ~100 ms-spaced chains. A human re-showing the same
/// line deliberately (seek back, replay) re-arrives seconds later at the
/// earliest — measured history puts virtually all bug duplicates under 500 ms
/// and virtually all genuine re-shows above 5 s.
pub const WATCH_BURST_WINDOW_MS: i64 = 5_000;

/// Collapse SV-28 poll-loop bursts out of a `watch:` encounter stream.
///
/// A `watch:<platform>:<title>:<lineStartMs>` source names ONE subtitle line
/// of one episode, and every token of one watched-line report shares one
/// `occurred_at_ms` — so several report instants for the same source chained
/// closer than [`WATCH_BURST_WINDOW_MS`] cannot be distinct displays; they are
/// one display reported repeatedly by the pre-SV-28 poll loop. The log is
/// append-only and those rows are already synced, so the repair lives here at
/// Level 2 (like all massed-repetition discounting — see
/// [`EncounterContext::ReviewAudio`]): every projection sees each burst as the
/// single display it was.
///
/// The LAST report of a burst is the one kept, wholesale: gloss labels resolve
/// a beat after a line appears, so the final report carries the settled gloss
/// context, and keeping an instant's rows together preserves genuine in-line
/// repeats ("no, no, no"), which share one instant and are not bursts.
///
/// Only the `watch:` namespace participates. Ambient sources name an app, not
/// a line — nearby same-word instants there are real repetition in real
/// speech — and `episode:`/review sources never carried the poll-loop bug.
pub fn collapse_watch_bursts(encounters: &[TokenEncounter]) -> Vec<&TokenEncounter> {
    use std::collections::{HashMap, HashSet};

    fn watch_source(e: &TokenEncounter) -> Option<&str> {
        e.source.as_deref().filter(|s| s.starts_with("watch:"))
    }

    // Distinct report instants per watch: line.
    let mut instants: HashMap<&str, Vec<i64>> = HashMap::new();
    for e in encounters {
        if let Some(src) = watch_source(e) {
            instants.entry(src).or_default().push(e.occurred_at_ms);
        }
    }

    // Chain-cluster each line's instants; a burst survives as its last instant.
    let mut kept: HashSet<(&str, i64)> = HashSet::new();
    for (src, mut ts) in instants {
        ts.sort_unstable();
        ts.dedup();
        for pair in ts.windows(2) {
            if pair[1] - pair[0] > WATCH_BURST_WINDOW_MS {
                kept.insert((src, pair[0]));
            }
        }
        if let Some(&last) = ts.last() {
            kept.insert((src, last));
        }
    }

    encounters
        .iter()
        .filter(|e| match watch_source(e) {
            Some(src) => kept.contains(&(src, e.occurred_at_ms)),
            None => true,
        })
        .collect()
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
    fn encounter_context_defaults_bare_and_pre_gloss_json_deserializes() {
        let e = TokenEncounter::new("es", "gato", None);
        assert_eq!(e.encounter_context, EncounterContext::Bare);

        // Wire compat: events serialized before the field existed (old
        // daemons, historical rows) must deserialize as bare. Unknown extra
        // keys (e.g. the short-lived `glossed` boolean) are ignored.
        let old_json = r#"{
            "id": "u1", "lang": "es", "surface": "gato",
            "reading": null, "pos": null, "source": null, "glossed": true,
            "occurredAtMs": 1, "createdAtMs": 1
        }"#;
        let parsed: TokenEncounter = serde_json::from_str(old_json).unwrap();
        assert_eq!(parsed.encounter_context, EncounterContext::Bare);

        // The wire spelling is camelCase key + snake_case value.
        let mut aided = TokenEncounter::new("es", "gato", None);
        aided.encounter_context = EncounterContext::HoverGlossed;
        let json = serde_json::to_string(&aided).unwrap();
        assert!(json.contains(r#""encounterContext":"hover_glossed""#), "json: {json}");
        let round: TokenEncounter = serde_json::from_str(&json).unwrap();
        assert_eq!(round.encounter_context, EncounterContext::HoverGlossed);
    }

    #[test]
    fn encounter_context_strings_round_trip() {
        for ctx in [
            EncounterContext::Bare,
            EncounterContext::Glossed,
            EncounterContext::HoverGlossed,
            EncounterContext::ReviewComprehension,
            EncounterContext::ReviewProduction,
        ] {
            assert_eq!(EncounterContext::parse(ctx.as_str()), Some(ctx));
        }
        assert_eq!(EncounterContext::parse("nope"), None);
    }

    #[test]
    fn gloss_field_defaults_none_and_round_trips() {
        // Pre-SV-20 wire payloads have no `gloss` key → None.
        let old_json = r#"{
            "id": "u1", "lang": "es", "surface": "gato",
            "reading": null, "pos": null, "source": null,
            "occurredAtMs": 1, "createdAtMs": 1
        }"#;
        let parsed: TokenEncounter = serde_json::from_str(old_json).unwrap();
        assert_eq!(parsed.gloss, None);

        let mut e = TokenEncounter::new("es", "llevar", None);
        e.encounter_context = EncounterContext::Glossed;
        e.gloss = Some("to carry".into());
        let json = serde_json::to_string(&e).unwrap();
        assert!(json.contains(r#""gloss":"to carry""#), "json: {json}");
        let round: TokenEncounter = serde_json::from_str(&json).unwrap();
        assert_eq!(round.gloss.as_deref(), Some("to carry"));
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

    fn at(surface: &str, source: &str, at_ms: i64) -> TokenEncounter {
        let mut e = TokenEncounter::new("es", surface, Some(source.into()));
        e.occurred_at_ms = at_ms;
        e
    }

    #[test]
    fn burst_collapses_to_its_last_report() {
        const LINE: &str = "watch:netflix:80220494:1011605";
        // A 10 Hz burst: 100 ms-spaced reports of one line, two tokens each.
        let mut encs = Vec::new();
        for i in 0..50 {
            encs.push(at("sos", LINE, i * 100));
            encs.push(at("martina", LINE, i * 100));
        }
        let kept = collapse_watch_bursts(&encs);
        assert_eq!(kept.len(), 2, "one report survives, both its tokens");
        assert!(kept.iter().all(|e| e.occurred_at_ms == 4_900), "the last report wins");
    }

    #[test]
    fn chain_semantics_collapse_a_long_paused_burst_entirely() {
        const LINE: &str = "watch:netflix:80220494:1011605";
        // Five minutes paused on a line: every consecutive gap is 100 ms, so
        // the whole run is ONE burst even though it spans far more than the
        // window end to end.
        let encs: Vec<_> = (0..3000).map(|i| at("sos", LINE, i * 100)).collect();
        assert_eq!(collapse_watch_bursts(&encs).len(), 1);
    }

    #[test]
    fn reports_beyond_the_window_are_distinct_displays() {
        const LINE: &str = "watch:netflix:80220488:52565";
        // Shown, then genuinely re-shown (seek back) a minute later, then a
        // small burst on the re-show: 2 displays.
        let encs = vec![at("sos", LINE, 0), at("sos", LINE, 60_000), at("sos", LINE, 60_100)];
        let kept = collapse_watch_bursts(&encs);
        assert_eq!(
            kept.iter().map(|e| e.occurred_at_ms).collect::<Vec<_>>(),
            vec![0, 60_100]
        );
    }

    #[test]
    fn in_line_repeats_share_an_instant_and_all_survive() {
        const LINE: &str = "watch:netflix:80220490:227885";
        // "no, no, no" in one line: three rows, one instant.
        let encs = vec![at("no", LINE, 500), at("no", LINE, 500), at("no", LINE, 500)];
        assert_eq!(collapse_watch_bursts(&encs).len(), 3);
    }

    #[test]
    fn non_watch_sources_are_untouched() {
        // Ambient: an app-level source; nearby instants are real repetition.
        let encs = vec![
            at("hacer", "ambient:com.spotify.client", 0),
            at("hacer", "ambient:com.spotify.client", 2_000),
            at("hacer", "episode:e1:line:1", 3_000),
            at("hacer", "episode:e1:line:1", 4_000),
            TokenEncounter::new("es", "hacer", None),
        ];
        assert_eq!(collapse_watch_bursts(&encs).len(), 5);
    }

    #[test]
    fn lines_do_not_collapse_across_each_other() {
        // Adjacent lines of one episode inside the window: different sources,
        // both kept.
        let encs = vec![
            at("sos", "watch:netflix:80220494:1000", 0),
            at("sos", "watch:netflix:80220494:3200", 2_200),
        ];
        assert_eq!(collapse_watch_bursts(&encs).len(), 2);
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
