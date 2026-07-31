//! Slicing a folded Level-2 projection into per-lemma rows, and back (SV-26).
//!
//! The in-memory cache already avoids re-folding within a process. This is the
//! part that survives one: a Cloud Run cold start, a deploy, or scale-to-zero
//! empties memory, and the next read pays a full replay of the user's history.
//! Persisting the fold turns that into a row read.
//!
//! ## Why one row per LEMMA
//!
//! Every field of the folded projection is per-lemma once you look:
//!
//! | `Deck` field | keyed by |
//! | --- | --- |
//! | `cards` | `(lemma, direction)` |
//! | `surface_case` | `lemma` |
//! | `encountered_as` | `lemma` |
//! | `review_day_words` | `(day, lemma)` |
//! | `LemmaAgg` | `lemma` |
//!
//! So `lemma_state` really is the state of a lemma — nothing in the projection
//! is deck-level except the watermark, which is why that lives on
//! `lemma_state_cursor` instead.
//!
//! ## This is a CACHE
//!
//! Hard constraint #3 and SV-26 both bind here: these rows are derived, never a
//! source of truth. Drop the tables and nothing is lost but speed; if they ever
//! disagree with the event log, the log wins. `projection_version` on the
//! cursor is what enforces that after a code change — see [`PROJECTION_VERSION`].

use std::collections::{BTreeSet, HashMap};

use savi_core::review::{Deck, Direction, EncounterRef, LemmaCards};
use savi_core::vocab::LemmaAgg;
use serde::{Deserialize, Serialize};

/// Bump when ANY input to the fold changes meaning: the analyzer or its
/// lemmatization table, `DepthWeights`, the FSRS weights, `MATURE_STABILITY_DAYS`,
/// or the stopword list. Rows stamped with an older version are ignored and
/// re-folded.
///
/// This is the price of materialising Level 2. Today a projection change
/// re-derives for free — un-stopwording nine words (v0.16.0) fixed every
/// affected lemma with no migration — and a stored fold silently keeps the old
/// answer instead. The version check turns "silently stale" into "rebuilt".
/// **2** — migration 0015 replaced 0014's JSONB columns with real relational
/// ones. Rows written under the old shape survive in the table (deleting them
/// in the migration would re-run on every startup, since `migrate()` has no
/// applied-migrations tracking) but their cursor now fails this check, so they
/// are unreachable and get replaced wholesale by the next save.
pub const PROJECTION_VERSION: i32 = 2;

/// One lemma's complete folded state — the row shape of `lemma_state`.
#[derive(Serialize, Deserialize, Clone)]
pub struct LemmaRow {
    pub lemma: String,
    /// The scheduled cards, per direction.
    pub cards: HashMap<Direction, LemmaCards>,
    /// `(uppercase-initial encounters, total)` — the ES proper-noun heuristic.
    pub surface_upper: u64,
    pub surface_total: u64,
    /// Distinct forms met, most recent first (what a card prompts with).
    pub encountered_as: Vec<EncounterRef>,
    /// UTC days this lemma was graded on, for throughput.
    pub review_days: Vec<i64>,
    /// The vocab accumulators (buckets, inventory).
    pub agg: LemmaAgg,
}

/// Decompose a folded projection into one row per lemma.
///
/// Lemmas are collected from EVERY source, not just `cards`: a lemma can have
/// vocab evidence with no scheduled card (an untracked word met once) or a
/// card with no aggregate. Missing either direction would silently drop state.
pub fn slice(deck: &Deck, aggs: &HashMap<String, LemmaAgg>) -> Vec<LemmaRow> {
    let mut lemmas: BTreeSet<&str> = BTreeSet::new();
    for (lemma, _) in deck.cards.keys() {
        lemmas.insert(lemma);
    }
    lemmas.extend(deck.surface_case.keys().map(String::as_str));
    lemmas.extend(deck.encountered_as.keys().map(String::as_str));
    lemmas.extend(deck.review_day_words.iter().map(|(_, l)| l.as_str()));
    lemmas.extend(aggs.keys().map(String::as_str));

    lemmas
        .into_iter()
        .map(|lemma| {
            let mut cards = HashMap::new();
            for direction in [Direction::Comprehension, Direction::Production] {
                if let Some(c) = deck.cards.get(&(lemma.to_string(), direction)) {
                    cards.insert(direction, c.clone());
                }
            }
            let (surface_upper, surface_total) =
                deck.surface_case.get(lemma).copied().unwrap_or((0, 0));
            let mut review_days: Vec<i64> = deck
                .review_day_words
                .iter()
                .filter(|(_, l)| l == lemma)
                .map(|(day, _)| *day)
                .collect();
            review_days.sort_unstable();
            LemmaRow {
                lemma: lemma.to_string(),
                cards,
                surface_upper,
                surface_total,
                encountered_as: deck.encountered_as.get(lemma).cloned().unwrap_or_default(),
                review_days,
                agg: aggs.get(lemma).cloned().unwrap_or_default(),
            }
        })
        .collect()
}

/// Rebuild the projection from its rows — the exact inverse of [`slice`].
pub fn assemble(rows: Vec<LemmaRow>) -> (Deck, HashMap<String, LemmaAgg>) {
    let mut deck = Deck::default();
    let mut aggs = HashMap::new();
    for row in rows {
        for (direction, cards) in row.cards {
            deck.cards.insert((row.lemma.clone(), direction), cards);
        }
        // Only re-insert what was actually present: a zeroed surface_case entry
        // would make `is_probable_proper_noun` divide by a total that the fold
        // never recorded.
        if row.surface_total > 0 {
            deck.surface_case
                .insert(row.lemma.clone(), (row.surface_upper, row.surface_total));
        }
        if !row.encountered_as.is_empty() {
            deck.encountered_as.insert(row.lemma.clone(), row.encountered_as);
        }
        for day in row.review_days {
            deck.review_day_words.insert((day, row.lemma.clone()));
        }
        if row.agg.bucket().is_some() || row.agg.exposures > 0 {
            aggs.insert(row.lemma.clone(), row.agg);
        }
    }
    (deck, aggs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use savi_core::encounter::{EncounterContext, LearningAction, TokenEncounter};
    use savi_core::review::{proficiency_map, DepthWeights, ReviewEvent};

    const T0: i64 = 1_753_189_200_000;
    const DAY: i64 = 86_400_000;

    fn enc(surface: &str, ctx: EncounterContext, gloss: Option<&str>, at: i64) -> TokenEncounter {
        let mut e = TokenEncounter::new("es", surface, Some("episode:1:line:2".into()));
        e.encounter_context = ctx;
        e.gloss = gloss.map(str::to_string);
        e.occurred_at_ms = T0 + at;
        e
    }

    fn folded() -> (Deck, HashMap<String, LemmaAgg>) {
        let encounters = vec![
            enc("saber", EncounterContext::Bare, None, DAY),
            enc("sabia", EncounterContext::Glossed, Some("to know"), 2 * DAY),
            enc("Nube", EncounterContext::Bare, None, 3 * DAY),
            enc("nube", EncounterContext::HoverGlossed, Some("cloud"), 4 * DAY),
        ];
        let reviews = vec![{
            let mut r =
                ReviewEvent::new("es", "nube", "cloud", Direction::Comprehension, 3);
            r.occurred_at_ms = T0 + 5 * DAY;
            r
        }];
        let actions = vec![LearningAction::marked_known("es", "pañuelo")];
        let lemmatize = |e: &TokenEncounter| Some(e.surface.to_lowercase());

        let deck = Deck::fold("es", &encounters, &reviews, DepthWeights::default(), lemmatize);
        let mut aggs = HashMap::new();
        savi_core::vocab::aggregate_into(&mut aggs, "es", &encounters, &actions, lemmatize);
        (deck, aggs)
    }

    /// The property every restore depends on: a sliced-and-reassembled
    /// projection must answer identically to the one that was folded. If this
    /// drifts, a cold start silently serves different numbers than a warm one.
    #[test]
    fn slicing_and_reassembling_preserves_the_projection() {
        let (deck, aggs) = folded();
        let now = T0 + 6 * DAY;

        let (restored, restored_aggs) = assemble(slice(&deck, &aggs));

        assert_eq!(proficiency_map(&restored, now), proficiency_map(&deck, now));
        assert_eq!(
            savi_core::review::known_lemmas(&restored, Direction::Comprehension),
            savi_core::review::known_lemmas(&deck, Direction::Comprehension)
        );
        assert_eq!(restored.cards.len(), deck.cards.len());
        assert_eq!(restored.surface_case, deck.surface_case);
        assert_eq!(restored.encountered_as, deck.encountered_as);
        assert_eq!(restored.review_day_words, deck.review_day_words);
        assert_eq!(restored_aggs.len(), aggs.len());
        for (lemma, agg) in &aggs {
            assert_eq!(restored_aggs[lemma].bucket(), agg.bucket(), "bucket for {lemma}");
            assert_eq!(restored_aggs[lemma].exposures, agg.exposures, "exposures for {lemma}");
        }
    }

    /// A lemma with vocab evidence but no scheduled card (marked known, never
    /// met) must survive the round trip — collecting lemmas from `cards` alone
    /// would drop it, and the word would silently un-know itself on restart.
    #[test]
    fn a_lemma_with_no_card_still_round_trips() {
        let (deck, aggs) = folded();
        assert!(aggs.contains_key("pañuelo"), "fixture must cover the card-less case");

        let (_, restored_aggs) = assemble(slice(&deck, &aggs));

        assert_eq!(
            restored_aggs.get("pañuelo").and_then(|a| a.bucket()),
            aggs["pañuelo"].bucket()
        );
    }

    /// Throughput reads `review_day_words`, which is keyed `(day, lemma)` —
    /// the one field whose per-lemma shape is non-obvious.
    #[test]
    fn review_days_survive_the_round_trip() {
        let (deck, aggs) = folded();
        let now = T0 + 6 * DAY;
        assert!(!deck.review_day_words.is_empty(), "fixture must have a graded review");

        let (restored, _) = assemble(slice(&deck, &aggs));

        assert_eq!(
            restored.measured_throughput_per_day(now, 30),
            deck.measured_throughput_per_day(now, 30)
        );
    }

    /// Serialization is what actually crosses the DB boundary, so the round
    /// trip has to hold through JSON too, not just in memory.
    #[test]
    fn rows_survive_a_json_round_trip() {
        let (deck, aggs) = folded();
        let now = T0 + 6 * DAY;

        let json = serde_json::to_string(&slice(&deck, &aggs)).unwrap();
        let rows: Vec<LemmaRow> = serde_json::from_str(&json).unwrap();
        let (restored, _) = assemble(rows);

        assert_eq!(proficiency_map(&restored, now), proficiency_map(&deck, now));
    }
}
