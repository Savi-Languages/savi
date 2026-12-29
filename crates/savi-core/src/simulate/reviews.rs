use crate::review::{
    apply_expected_review, assemble_session, Deck, DepthWeights, Direction,
    ImplicitEffect, SessionScoring, REVIEW_HORIZON_DAYS, SENSE_CAP,
};
use crate::wordvalue::{EncounterModel, WordValue, DEFAULT_PRIOR_STRENGTH};

/// One simulated review session: assemble the top-`n` urgency words exactly
/// as the real reviewer would, then apply the expected-value review to each
/// presentable sense and the fold's cross-direction production touch.
pub(super) fn simulate_review_session(
    deck: &mut Deck,
    lang: &str,
    n: usize,
    t_d: i64,
    reviews_per_day: f64,
    day_seed: u64,
    exclude_lemma: &impl Fn(&str) -> bool,
    weights: &DepthWeights,
) {
    // SV-45: the reviewer ranks by expected comprehension gained, which needs
    // per-word value. The deck stores OCCURRENCE counts, not exposure days, so
    // this is the coarser of the two inputs `WordValue` accepts — acceptable
    // here because the simulation models a scheduler rather than serving one,
    // and noted so the difference from production is not silent.
    let counts: std::collections::HashMap<String, u64> = deck
        .cards
        .iter()
        .filter(|((_, d), _)| *d == Direction::Comprehension)
        .map(|((lemma, _), cards)| {
            (lemma.clone(), cards.exposure.values().sum::<u64>())
        })
        .collect();
    let values = WordValue::from_counts(lang, counts, DEFAULT_PRIOR_STRENGTH);
    let scoring = SessionScoring {
        values: &values,
        // The corpus token rate the caller is simulating is not threaded down
        // here; the trailing default the urgency model uses is close enough
        // for a projection, and it is the same for every candidate so it
        // cannot reorder them relative to one another by much.
        tokens_per_day: reviews_per_day.max(0.1) * 100.0,
        horizon_days: REVIEW_HORIZON_DAYS,
        model: EncounterModel::default(),
        weights: *weights,
        // The simulation models a real sitting, so it inherits the session's
        // due gate.
        require_due: true,
    };
    let session = assemble_session(
        deck,
        Direction::Comprehension,
        n,
        t_d,
        reviews_per_day.max(0.1),
        day_seed,
        // No exploration: the simulation MODELS a scheduler rather than
        // instrumenting one, and its projections should reflect pure ranked
        // selection.
        0.0,
        &scoring,
        exclude_lemma,
    );
    let picks: Vec<(String, Vec<String>)> = session
        .into_iter()
        .map(|c| (c.lemma, c.senses.into_iter().map(|s| s.sense_key).collect()))
        .collect();
    for (lemma, sense_keys) in picks {
        for key in &sense_keys {
            if let Some(cards) = deck
                .cards
                .get_mut(&(lemma.clone(), Direction::Comprehension))
            {
                if let Some(state) = cards.senses.get_mut(key.as_str()) {
                    apply_expected_review(state, t_d);
                    *cards.exposure.entry(key.clone()).or_default() += 1;
                }
            }
            // An observed comprehension review implicitly reinforces the
            // production direction — the fold's Rev branch, replayed.
            let sibling = deck
                .cards
                .entry((lemma.clone(), Direction::Production))
                .or_default();
            sibling.touch(
                Some(key),
                Some(key),
                ImplicitEffect::Reinforce {
                    weight: weights.cross_from_comprehension,
                    full_anchor_reset: true,
                    difficulty_step: 0.0,
                    scale_by_retrievability: false,
                },
                t_d,
                weights.passive_seed_stability,
            );
        }
    }
}

/// The governing comprehension sense's stability — the lowest among the
/// presentable senses, i.e. the same sense [`known_lemmas`] gates on.
pub(super) fn governing_stability(deck: &Deck, lemma: &str) -> f64 {
    deck.cards
        .get(&(lemma.to_string(), Direction::Comprehension))
        .map(|cards| {
            cards
                .presentable_senses(SENSE_CAP)
                .iter()
                .map(|(_, s)| s.stability)
                .fold(f64::INFINITY, f64::min)
        })
        .filter(|s| s.is_finite())
        .unwrap_or(0.0)
}
