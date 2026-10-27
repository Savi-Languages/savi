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
//! | `scene_lapses` | `(lemma, scene)` |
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
//! cursor is what enforces that after a code change — see
//! [`PROJECTION_VERSION`].

use std::collections::{BTreeSet, HashMap};

use savi_core::review::{Deck, Direction, EncounterRef, LemmaCards};
use savi_core::vocab::LemmaAgg;
use serde::{Deserialize, Serialize};

/// Bump when ANY input to the fold changes meaning: the analyzer or its
/// lemmatization table, `DepthWeights`, the FSRS weights,
/// `MATURE_STABILITY_DAYS`, or the stopword list. Rows stamped with an older
/// version are ignored and re-folded.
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
///
/// **3** — SV-26 bucket-ENTRY instants (`bucket_since_ms` on the aggregate, the
/// maturity edge on the deck). A transition is knowable only during the replay
/// that produced it, so rows written before this carry no answer at all — and
/// a restored projection with no entry instants reports every gain as zero.
/// That is silent wrongness, which is precisely what this version exists to
/// convert into a rebuild. The next read after deploy pays one full fold.
///
/// **4** — the ES lemmatization table changed meaning. A form that is also a
/// lemma in its own right now competes for itself, so 179 of the 1,200
/// commonest Spanish words stop being filed under a verb they merely conjugate
/// to (`casa` under `casar`, `agua` under `aguar`). Lemmas are the KEY of every
/// stored row, so this is the case the version exists for: the old rows are not
/// stale, they are filed under names that no longer exist.
///
/// **5** — SV-40 per-view rotation. The fold now keeps several example LINES
/// per surface rather than one, so `encountered_as` has a different shape and
/// migration 0017 moves `lemma_form`'s key to match. This is the version's
/// subtler case: rows folded under the old rule are not WRONG, they are THIN
/// — one line per form, nothing for the rotation to walk — and thin is
/// invisible. The torn-state guard checks `lemma_state` emptiness only, so
/// nothing else would ever notice, and every restored deck would quietly
/// serve a card that never rotates.
///
/// Never invalidate by deleting `lemma_form` rows instead. An empty table
/// beside a live cursor restores a deck with an empty `encountered_as`,
/// re-folds nothing, and every card silently loses its context entirely.
///
/// **7** — SV-10's one-lapse-per-scene cap (`Deck::scene_lapses`), now
/// persisted in `lemma_scene_lapse` (migration 0033). It lived only on the
/// in-memory deck, so a restored projection forgot which scenes had already
/// lapsed a word, and the next tap in the same scene lapsed it again: warm
/// and cold instances disagreed on stability and difficulty. Rows saved
/// before carry no cap state at all, which is the same silent wrongness, so
/// they are refolded.
pub const PROJECTION_VERSION: i32 = 7;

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
    /// The comprehension-maturity edge: `Some((true, at))` if it became mature
    /// then and still is, `Some((false, at))` if it stopped being mature then,
    /// `None` if it has never been mature.
    ///
    /// Persisted because it is a TRANSITION, and a transition is knowable only
    /// during the replay that produced it. Restoring a projection without it
    /// would leave a cold instance unable to say when anything became known —
    /// which is exactly what the gains row needs, and exactly what a full
    /// re-fold used to be for.
    pub maturity: Option<(bool, i64)>,
    /// The scenes a tap has already lapsed this lemma in, sorted — the
    /// one-lapse-per-scene cap. A restore without it lets the same scene lapse
    /// the word a second time, which is the very thing the cap exists to stop.
    #[serde(default)]
    pub scene_lapses: Vec<String>,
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
    // A lemma can be mature with no cards under its own key in the maps above
    // only in principle, but its maturity EDGE is state in its own right —
    // collect from there too, so no lemma's transition is silently dropped.
    lemmas.extend(deck.mature_since.keys().map(String::as_str));
    lemmas.extend(deck.de_matured_at.keys().map(String::as_str));
    lemmas.extend(deck.scene_lapses.iter().map(|(l, _)| l.as_str()));

    lemmas
        .into_iter()
        .map(|lemma| {
            let mut cards = HashMap::new();
            for direction in [Direction::Comprehension, Direction::Production] {
                if let Some(c) = deck.cards.get(&(lemma.to_string(), direction))
                {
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
            let mut scene_lapses: Vec<String> = deck
                .scene_lapses
                .iter()
                .filter(|(l, _)| l == lemma)
                .map(|(_, scene)| scene.clone())
                .collect();
            scene_lapses.sort_unstable();
            LemmaRow {
                lemma: lemma.to_string(),
                cards,
                surface_upper,
                surface_total,
                encountered_as: deck
                    .encountered_as
                    .get(lemma)
                    .cloned()
                    .unwrap_or_default(),
                review_days,
                agg: aggs.get(lemma).cloned().unwrap_or_default(),
                maturity: deck.maturity_changed_at(lemma),
                scene_lapses,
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
            deck.surface_case.insert(
                row.lemma.clone(),
                (row.surface_upper, row.surface_total),
            );
        }
        if !row.encountered_as.is_empty() {
            deck.encountered_as
                .insert(row.lemma.clone(), row.encountered_as);
        }
        for day in row.review_days {
            deck.review_day_words.insert((day, row.lemma.clone()));
        }
        for scene in row.scene_lapses {
            deck.scene_lapses.insert((row.lemma.clone(), scene));
        }
        match row.maturity {
            Some((true, at)) => {
                deck.mature_since.insert(row.lemma.clone(), at);
            }
            Some((false, at)) => {
                deck.de_matured_at.insert(row.lemma.clone(), at);
            }
            None => {}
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
    use savi_core::encounter::{
        EncounterContext, LearningAction, TokenEncounter,
    };
    use savi_core::review::{proficiency_map, DepthWeights, ReviewEvent};

    const T0: i64 = 1_753_189_200_000;
    const DAY: i64 = 86_400_000;

    fn enc(
        surface: &str,
        ctx: EncounterContext,
        gloss: Option<&str>,
        at: i64,
    ) -> TokenEncounter {
        let mut e =
            TokenEncounter::new("es", surface, Some("episode:1:line:2".into()));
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
            enc(
                "nube",
                EncounterContext::HoverGlossed,
                Some("cloud"),
                4 * DAY,
            ),
        ];
        let reviews = vec![{
            let mut r = ReviewEvent::new(
                "es",
                "nube",
                "cloud",
                Direction::Comprehension,
                3,
            );
            r.occurred_at_ms = T0 + 5 * DAY;
            r
        }];
        let actions = vec![LearningAction::marked_known("es", "pañuelo")];
        let lemmatize = |e: &TokenEncounter| Some(e.surface.to_lowercase());

        let deck = Deck::fold(
            "es",
            &encounters,
            &reviews,
            DepthWeights::default(),
            lemmatize,
        );
        let mut aggs = HashMap::new();
        savi_core::vocab::aggregate_into(
            &mut aggs,
            "es",
            &encounters,
            &actions,
            lemmatize,
        );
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

        assert_eq!(
            proficiency_map(&restored, now),
            proficiency_map(&deck, now)
        );
        assert_eq!(
            savi_core::review::known_lemmas(
                &restored,
                Direction::Comprehension
            ),
            savi_core::review::known_lemmas(&deck, Direction::Comprehension)
        );
        assert_eq!(restored.cards.len(), deck.cards.len());
        assert_eq!(restored.surface_case, deck.surface_case);
        assert_eq!(restored.encountered_as, deck.encountered_as);
        assert_eq!(restored.review_day_words, deck.review_day_words);
        assert_eq!(restored_aggs.len(), aggs.len());
        for (lemma, agg) in &aggs {
            assert_eq!(
                restored_aggs[lemma].bucket(),
                agg.bucket(),
                "bucket for {lemma}"
            );
            assert_eq!(
                restored_aggs[lemma].exposures, agg.exposures,
                "exposures for {lemma}"
            );
        }
        assert_eq!(
            savi_core::review::bucket_standings(&restored, &restored_aggs),
            savi_core::review::bucket_standings(&deck, &aggs),
            "a restored projection must answer the gains question identically"
        );
    }

    /// The entry instants specifically, because they are what a cold instance
    /// cannot re-derive: the fold that knew them is gone. If they do not
    /// survive the round trip, a Cloud Run cold start reports zero progress in
    /// every window and there is nothing in the response to say so.
    #[test]
    fn bucket_entry_instants_survive_the_round_trip() {
        let (deck, aggs) = folded();
        let rows = slice(&deck, &aggs);
        assert!(
            rows.iter().any(|r| r.agg.bucket_since_ms.is_some()),
            "fixture must have a dated bucket entry, or this proves nothing"
        );

        let (restored, restored_aggs) = assemble(rows);

        for (lemma, agg) in &aggs {
            assert_eq!(
                restored_aggs[lemma].bucket_since_ms, agg.bucket_since_ms,
                "entry instant for {lemma}"
            );
        }
        assert_eq!(restored.mature_since, deck.mature_since);
        assert_eq!(restored.de_matured_at, deck.de_matured_at);
    }

    /// The maturity edge is the half that lives on the DECK rather than the
    /// aggregate, so it round-trips through a different column and needs its
    /// own coverage with a word that actually matured.
    #[test]
    fn a_matured_lemmas_edge_survives_the_round_trip() {
        use savi_core::review::ReviewEvent;
        const DAY_MS: i64 = 86_400_000;

        let reviews: Vec<ReviewEvent> = [20, 50, 100]
            .into_iter()
            .map(|d| {
                let mut r = ReviewEvent::new(
                    "es",
                    "gato",
                    "cat",
                    Direction::Comprehension,
                    4,
                );
                r.occurred_at_ms = T0 + d * DAY_MS;
                r
            })
            .collect();
        let deck =
            Deck::fold("es", &[], &reviews, DepthWeights::default(), |_| None);
        let aggs: HashMap<String, LemmaAgg> = HashMap::new();
        let edge = deck
            .maturity_changed_at("gato")
            .expect("spaced reviews mature the word");
        assert!(edge.0, "precondition: gato is mature");

        let (restored, _) = assemble(slice(&deck, &aggs));

        assert_eq!(restored.maturity_changed_at("gato"), Some(edge));
    }

    /// The one-lapse-per-scene cap, across a cold restore.
    ///
    /// Reproduces the reviewer's case with the real fold, slice, assemble and
    /// `fold_more`: a word tapped in scene s1, the projection restored, then
    /// the same word tapped in s1 again. A warm deck skips the second tap; a
    /// restore that forgot the cap lapsed it again, and the two disagreed on
    /// stability and difficulty for the same history.
    #[test]
    fn a_scene_tap_is_capped_after_a_restore_too() {
        let tap = |at: i64| {
            let mut e = TokenEncounter::new(
                "es",
                "palabra",
                Some("chat:read:s1".into()),
            );
            e.encounter_context = EncounterContext::HoverGlossed;
            e.gloss = Some("word".into());
            e.occurred_at_ms = T0 + at;
            e
        };
        let reviews: Vec<ReviewEvent> = [0, 3, 10]
            .into_iter()
            .map(|d| {
                let mut r = ReviewEvent::new(
                    "es",
                    "palabra",
                    "word",
                    Direction::Comprehension,
                    3,
                );
                r.occurred_at_ms = T0 + d * DAY;
                r
            })
            .collect();
        let lemmatize = |e: &TokenEncounter| Some(e.surface.to_lowercase());
        let first = [tap(20 * DAY)];
        let second = [tap(20 * DAY + 60_000)];

        let mut warm = Deck::fold(
            "es",
            &first,
            &reviews,
            DepthWeights::default(),
            lemmatize,
        );
        let (mut cold, _) = assemble(slice(&warm, &HashMap::new()));
        assert_eq!(cold.scene_lapses, warm.scene_lapses);
        assert!(
            cold.scene_lapses
                .contains(&("palabra".to_string(), "s1".to_string())),
            "precondition: the first tap lapsed palabra in s1"
        );

        for deck in [&mut warm, &mut cold] {
            deck.fold_more(
                "es",
                &second,
                &[],
                DepthWeights::default(),
                lemmatize,
            );
        }
        let key = ("palabra".to_string(), Direction::Comprehension);
        assert_eq!(
            cold.cards[&key].senses, warm.cards[&key].senses,
            "a restored deck must cap the second tap exactly as a warm one"
        );
    }

    /// A lemma with vocab evidence but no scheduled card (marked known, never
    /// met) must survive the round trip — collecting lemmas from `cards` alone
    /// would drop it, and the word would silently un-know itself on restart.
    #[test]
    fn a_lemma_with_no_card_still_round_trips() {
        let (deck, aggs) = folded();
        assert!(
            aggs.contains_key("pañuelo"),
            "fixture must cover the card-less case"
        );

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
        assert!(
            !deck.review_day_words.is_empty(),
            "fixture must have a graded review"
        );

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

        assert_eq!(
            proficiency_map(&restored, now),
            proficiency_map(&deck, now)
        );
    }
}
