use super::*;
use crate::review::{LemmaCards, PairState};

/// Any instant past review.rs's corrupt-timestamp guard.
const EPOCH: i64 = 1_700_000_000_000;

/// A deck where each lemma has one "meaning" sense in BOTH directions
/// with the given stability and anchor (difficulty 5, one prior review).
fn deck_with(entries: &[(&str, f64, i64)]) -> Deck {
    let mut deck = Deck::default();
    for (lemma, stability, anchor_ms) in entries {
        for dir in [Direction::Comprehension, Direction::Production] {
            let mut cards = LemmaCards::default();
            cards.senses.insert(
                "meaning".to_string(),
                PairState {
                    stability: *stability,
                    difficulty: 5.0,
                    anchor_ms: *anchor_ms,
                    reviews: 1,
                },
            );
            cards
                .labels
                .insert("meaning".to_string(), "meaning".to_string());
            cards.exposure.insert("meaning".to_string(), 3);
            deck.cards.insert(((*lemma).to_string(), dir), cards);
        }
    }
    deck
}

fn ep(n: u32, runtime_min: f64, lemma_counts: &[(&str, u32)]) -> EpisodeCorpus {
    EpisodeCorpus {
        episode_number: n,
        runtime_minutes: runtime_min,
        token_count: lemma_counts.iter().map(|(_, c)| *c as u64).sum::<u64>()
            * 2,
        speaking_ms: (runtime_min * 30_000.0) as i64,
        lemma_counts: lemma_counts
            .iter()
            .map(|(l, c)| ((*l).to_string(), *c))
            .collect(),
    }
}

fn params(reviews_per_day: f64, view_minutes_per_day: f64) -> SimParams {
    SimParams {
        reviews_per_day,
        view_minutes_per_day,
        watch_glossed: false,
        gloss_threshold: 0.8,
        now_ms: EPOCH,
        seed: 42,
    }
}

#[test]
fn session_sizes_spread_fractional_rates() {
    assert_eq!(session_sizes(0.5, 4), vec![0, 1, 0, 1]);
    assert_eq!(session_sizes(12.5, 2), vec![12, 13]);
    assert_eq!(session_sizes(0.0, 3), vec![0, 0, 0]);
}

#[test]
fn episodes_pack_into_days_by_runtime_budget() {
    let eps = vec![ep(1, 30.0, &[]), ep(2, 30.0, &[]), ep(3, 30.0, &[])];
    assert_eq!(watch_days(&eps, 60.0), vec![0, 0, 1]);
    // An episode longer than the daily budget finishes days later.
    let long = vec![ep(1, 60.0, &[]), ep(2, 60.0, &[])];
    assert_eq!(watch_days(&long, 30.0), vec![1, 3]);
}

#[test]
fn identical_inputs_produce_identical_outcomes() {
    let deck = deck_with(&[
        ("casa", 5.0, EPOCH - 2 * DAY_MS),
        ("perro", 1.0, EPOCH - 10 * DAY_MS),
    ]);
    let eps = vec![
        ep(1, 45.0, &[("casa", 5), ("perro", 3), ("nuevo", 7)]),
        ep(2, 45.0, &[("casa", 2), ("lejos", 4)]),
    ];
    let a = simulate_show(&deck, "es", &eps, &params(10.0, 45.0), |_| false);
    let b = simulate_show(&deck, "es", &eps, &params(10.0, 45.0), |_| false);
    assert_eq!(a, b);
}

#[test]
fn watch_driven_maturation_is_a_gain_when_reviews_alone_would_not_cross() {
    // S = 20d, last seen 20 days ago → r = 0.9; a single bare watch
    // exposure multiplies stability by ≈1.41, crossing the 21d line.
    // With zero reviews the counterfactual cannot cross → a show gain
    // (and the settle period, having no reviews, changes nothing).
    let deck = deck_with(&[("casi", 20.0, EPOCH - 20 * DAY_MS)]);
    let eps = vec![ep(1, 60.0, &[("casi", 1)])];
    let out = simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
    assert_eq!(out.gained.len(), 1, "gained: {:?}", out.gained);
    assert_eq!(out.gained[0].lemma, "casi");
    assert!(out.gained[0].end_stability_days >= 21.0);
    assert_eq!(out.seeded, 0, "casi was already in the deck");
}

#[test]
fn settle_reviews_mature_the_words_the_show_seeds() {
    // The degenerate case found in the field: a NEW word cannot reach the
    // 21-day line inside a short viewing window, so counting at the last
    // episode reported 0 gains whenever reviews were on. The settle
    // period fixes it: watching seeds the word, the following weeks'
    // reviews mature it in the combined run, and the counterfactual never
    // met it at all → a real, attributable gain.
    let eps = vec![ep(1, 45.0, &[("oscuridad", 3)])];
    let out =
        simulate_show(&Deck::default(), "es", &eps, &params(5.0, 60.0), |_| {
            false
        });
    assert_eq!(out.sim_days, 1, "the viewing window itself is one day");
    assert_eq!(out.seeded, 1);
    assert_eq!(out.gained.len(), 1, "gained: {:?}", out.gained);
    assert_eq!(out.gained[0].lemma, "oscuridad");
    assert!(out.gained[0].end_stability_days >= 21.0);
}

#[test]
fn seeded_counts_only_never_met_corpus_lemmas() {
    let deck = deck_with(&[("casa", 5.0, EPOCH - 2 * DAY_MS)]);
    let eps = vec![ep(1, 45.0, &[("casa", 2), ("nuevo", 1), ("lejos", 1)])];
    let out = simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
    assert_eq!(
        out.seeded, 2,
        "casa was already met; nuevo and lejos are new"
    );
}

#[test]
fn excluded_lemmas_do_not_count_as_seeded() {
    let eps = vec![ep(1, 45.0, &[("müller", 4)])];
    let out =
        simulate_show(&Deck::default(), "es", &eps, &params(0.0, 60.0), |l| {
            l == "müller"
        });
    assert_eq!(out.seeded, 0);
}

#[test]
fn review_only_maturation_is_subtracted_by_the_counterfactual() {
    // Same word, but with reviews available the counterfactual reviews it
    // too (it is the only candidate) and crosses on its own → NOT a gain
    // attributable to the show.
    let deck = deck_with(&[("casi", 20.0, EPOCH - 20 * DAY_MS)]);
    let eps = vec![ep(1, 60.0, &[("casi", 1)])];
    let out = simulate_show(&deck, "es", &eps, &params(5.0, 60.0), |_| false);
    assert!(out.gained.is_empty(), "gained: {:?}", out.gained);
}

#[test]
fn known_ratio_is_measured_before_the_episodes_updates() {
    // A corpus of one never-met lemma: recall is 0 at watch time even
    // though watching then seeds and strengthens it.
    let eps = vec![ep(1, 30.0, &[("nuevo", 10)])];
    let out =
        simulate_show(&Deck::default(), "es", &eps, &params(0.0, 60.0), |_| {
            false
        });
    assert_eq!(out.known_ratio, 0.0);
}

#[test]
fn known_ratio_reflects_current_recall_of_met_words() {
    let deck = deck_with(&[("casa", 100.0, EPOCH - DAY_MS)]);
    let eps = vec![ep(1, 30.0, &[("casa", 10)])];
    let out = simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
    assert!(out.known_ratio > 0.95, "got {}", out.known_ratio);
}

#[test]
fn excluded_lemmas_never_gain_or_count_toward_known_ratio() {
    // Watch-gainable (same shape as the gain test) but excluded — a
    // proper noun must not appear as a vocabulary gain or drag known-%.
    let deck = deck_with(&[("müller", 20.0, EPOCH - 20 * DAY_MS)]);
    let eps = vec![ep(1, 60.0, &[("müller", 1)])];
    let out =
        simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |l| l == "müller");
    assert!(out.gained.is_empty());
    assert_eq!(
        out.known_ratio, 0.0,
        "excluded tokens leave the accumulator empty"
    );
}

#[test]
fn outcome_totals_and_wpm() {
    let mut e1 = ep(1, 20.0, &[("casa", 1)]);
    e1.token_count = 300;
    e1.speaking_ms = 120_000;
    let mut e2 = ep(2, 25.0, &[("casa", 1)]);
    e2.token_count = 200;
    e2.speaking_ms = 80_000;
    let out = simulate_show(
        &Deck::default(),
        "es",
        &[e1, e2],
        &params(0.0, 60.0),
        |_| false,
    );
    assert_eq!(out.token_count, 500);
    assert_eq!(out.speaking_ms, 200_000);
    // 500 tokens over 200s of speech = 150 words/min.
    assert!(
        (out.words_per_minute - 150.0).abs() < 1e-9,
        "got {}",
        out.words_per_minute
    );
    assert!((out.total_runtime_minutes - 45.0).abs() < 1e-9);
    assert_eq!(out.sim_days, 1);
}

#[test]
fn empty_corpus_yields_a_zeroed_outcome() {
    let out =
        simulate_show(&Deck::default(), "es", &[], &params(10.0, 60.0), |_| {
            false
        });
    assert_eq!(out.sim_days, 0);
    assert_eq!(out.known_ratio, 0.0);
    assert!(out.gained.is_empty());
    assert_eq!(out.words_per_minute, 0.0);
    assert_eq!(out.seeded, 0);
}

#[test]
fn glossed_watching_restudies_weak_words_and_lifts_later_recall() {
    // "raro" at S = 2d, last seen 20 days ago → r ≈ 0.55, well below the
    // 0.8 gloss threshold, so with glossing on its exposure is GLOSSED
    // (full anchor reset) rather than bare (partial move). By episode 2
    // the next day, the glossed run recalls it near-perfectly while the
    // bare run's anchor still sits days back — so the season-wide
    // known-ratio must come out strictly higher with glossing on.
    let deck = deck_with(&[("raro", 2.0, EPOCH - 20 * DAY_MS)]);
    let eps = vec![ep(1, 30.0, &[("raro", 1)]), ep(2, 30.0, &[("raro", 1)])];
    let mut glossed_params = params(0.0, 30.0);
    glossed_params.watch_glossed = true;
    let glossed = simulate_show(&deck, "es", &eps, &glossed_params, |_| false);
    let bare = simulate_show(&deck, "es", &eps, &params(0.0, 30.0), |_| false);
    assert!(
        glossed.known_ratio > bare.known_ratio,
        "glossed {} vs bare {}",
        glossed.known_ratio,
        bare.known_ratio
    );
}

#[test]
fn well_known_words_are_never_glossed() {
    // r(20d at S=20) = 0.9 ≥ the 0.8 threshold: glossing never fires, so
    // a glossed-mode run is bit-identical to a bare run.
    let deck = deck_with(&[("casi", 20.0, EPOCH - 20 * DAY_MS)]);
    let eps = vec![ep(1, 60.0, &[("casi", 1)])];
    let mut glossed_params = params(0.0, 60.0);
    glossed_params.watch_glossed = true;
    let glossed = simulate_show(&deck, "es", &eps, &glossed_params, |_| false);
    let bare = simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
    assert_eq!(glossed, bare);
}
