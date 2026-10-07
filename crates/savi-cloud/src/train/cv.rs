//! SV-23: honest generalization estimates, and the gate that decides whether a
//! fit is worth shipping.
//!
//! The likelihood-ratio test in `select` decides which knobs may move. It is
//! measured on training data and will happily bless an improvement that does
//! not generalize. This module answers the different question: does the fitted
//! vector predict reviews it has never seen better than the anchored one?

use std::collections::{HashMap, HashSet};

use savi_core::review::DepthWeights;

use super::dataset::{Dataset, Example};
use super::loss::{self, LossStats};
use super::select::{fit_subset, SearchBudget};

/// Reviews split into `k` folds **by card**.
///
/// Grouped, not random. A card's later reviews are downstream of its earlier
/// ones — the same memory state, carried forward — so putting review #1 in
/// train and review #2 in test leaks the answer and flatters the score. The
/// group is therefore the card, never the individual rating.
///
/// A time-based split, the usual default for sequential data, is useless on
/// this dataset: all 1,061 ratings landed inside a single month.
pub fn group_folds(
    examples: &[Example],
    k: usize,
    seed: u64,
) -> Vec<HashSet<String>> {
    let mut cards: Vec<(String, String, savi_core::review::Direction)> =
        examples
            .iter()
            .map(|e| e.card.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
    // Sorted before shuffling so the assignment depends on the seed alone and
    // not on HashSet iteration order, which is not reproducible across runs.
    cards.sort();

    let mut assignment: HashMap<
        &(String, String, savi_core::review::Direction),
        usize,
    > = HashMap::new();
    // A cheap deterministic hash-shuffle: no RNG state to thread, and stable
    // across platforms.
    for (idx, card) in cards.iter().enumerate() {
        let mut h = seed
            .wrapping_add(idx as u64)
            .wrapping_mul(6_364_136_223_846_793_005);
        h ^= h >> 33;
        assignment.insert(card, (h % k.max(1) as u64) as usize);
    }

    let mut folds = vec![HashSet::new(); k.max(1)];
    for e in examples {
        let f = assignment[&e.card];
        folds[f].insert(e.review_id.clone());
    }
    folds
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CvResult {
    pub folds: usize,
    /// Out-of-fold performance of the anchored vector.
    pub anchored: LossStats,
    /// Out-of-fold performance of vectors refit on each fold's training half.
    pub fitted: LossStats,
    /// anchored − fitted. Positive = the fit helps.
    pub improvement: f64,
    /// Standard error of that paired difference.
    pub stderr: f64,
    /// improvement / stderr. The ship gate wants > 1.
    pub z: f64,
    pub adopt: bool,
    pub note: String,
}

/// Cross-validated comparison of anchored vs fitted, refitting inside each
/// fold.
///
/// The refit is the point. Scoring a single globally-fitted vector on held-out
/// reviews would still be contaminated — those reviews helped choose the very
/// weights being scored. Refitting on each training split and scoring only the
/// held-out one is the only version that answers "would this have helped on
/// data we had never seen".
///
/// Note that held-out ratings still **replay** — they happened, and they move
/// memory state. They are merely excluded from the training objective. See
/// `Dataset::predictions`.
pub fn cross_validate(
    dataset: &Dataset,
    free: &[usize],
    k: usize,
    budget: SearchBudget,
    seed: u64,
) -> CvResult {
    let folds = group_folds(dataset.examples(), k, seed);
    let mut anchored_preds: Vec<(f64, bool)> = Vec::new();
    let mut fitted_preds: Vec<(f64, bool)> = Vec::new();

    for test_ids in &folds {
        if test_ids.is_empty() {
            continue;
        }
        let train_ids: HashSet<String> = dataset
            .kept_ids()
            .iter()
            .filter(|id| !test_ids.contains(*id))
            .cloned()
            .collect();

        let mut objective = |w: DepthWeights| {
            let preds = dataset.predictions(w, Some(&train_ids));
            loss::evaluate(&preds).log_likelihood
        };
        let (fitted, _, _) =
            fit_subset(&mut objective, DepthWeights::ANCHORED, free, budget);

        // Score BOTH models on exactly the same held-out reviews, in the same
        // order, so the difference can be treated as paired.
        let mut a = dataset.predictions(DepthWeights::ANCHORED, Some(test_ids));
        let mut f = dataset.predictions(fitted, Some(test_ids));
        anchored_preds.append(&mut a);
        fitted_preds.append(&mut f);
    }

    let anchored = loss::evaluate(&anchored_preds);
    let fitted = loss::evaluate(&fitted_preds);
    let improvement = anchored.log_loss - fitted.log_loss;
    let stderr = loss::paired_diff_stderr(&anchored_preds, &fitted_preds);
    let z = if stderr.is_finite() && stderr > 0.0 {
        improvement / stderr
    } else {
        0.0
    };

    // One standard error is a deliberately modest bar — this is a personal
    // tool, not a clinical trial — but it does rule out the case that keeps
    // biting: a visibly "better" number that is entirely sampling noise.
    let adopt = !free.is_empty() && improvement > 0.0 && z > 1.0;
    let note = if free.is_empty() {
        "no parameter cleared the likelihood-ratio bar; nothing to adopt".into()
    } else if !adopt {
        format!(
            "cross-validated gain {improvement:+.4} nats is {z:.2} SE — under \
                 the 1 SE bar, so the anchored vector stands"
        )
    } else {
        format!("cross-validated gain {improvement:+.4} nats at {z:.2} SE")
    };

    CvResult {
        folds: k,
        anchored,
        fitted,
        improvement,
        stderr,
        z,
        adopt,
        note,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use savi_core::review::Direction;

    fn ex(card: &str, id: &str) -> Example {
        Example {
            review_id: id.to_string(),
            card: (card.to_string(), "s".to_string(), Direction::Comprehension),
            recalled: true,
            prior_reviews: 0,
        }
    }

    #[test]
    fn every_rating_of_one_card_lands_in_a_single_fold() {
        // The leakage guard. If a card straddles folds, its later reviews are
        // predicted from state its own earlier reviews built — in the training
        // half — and the held-out score is a fiction.
        let examples: Vec<Example> = (0..40)
            .flat_map(|c| {
                (0..3).map(move |r| {
                    ex(&format!("card{c}"), &format!("card{c}-{r}"))
                })
            })
            .collect();
        let folds = group_folds(&examples, 5, 99);

        for c in 0..40 {
            let ids: Vec<String> =
                (0..3).map(|r| format!("card{c}-{r}")).collect();
            let containing: Vec<usize> = folds
                .iter()
                .enumerate()
                .filter(|(_, f)| ids.iter().any(|id| f.contains(id)))
                .map(|(i, _)| i)
                .collect();
            assert_eq!(
                containing.len(),
                1,
                "card{c} spread across {containing:?}"
            );
        }
    }

    #[test]
    fn folds_partition_every_example_exactly_once() {
        let examples: Vec<Example> = (0..97)
            .map(|i| ex(&format!("card{i}"), &format!("r{i}")))
            .collect();
        let folds = group_folds(&examples, 5, 3);
        let total: usize = folds.iter().map(|f| f.len()).sum();
        assert_eq!(total, 97);
        let union: HashSet<&String> = folds.iter().flatten().collect();
        assert_eq!(union.len(), 97, "no example may appear in two folds");
    }

    #[test]
    fn folds_are_deterministic_for_a_seed_and_differ_across_seeds() {
        let examples: Vec<Example> = (0..60)
            .map(|i| ex(&format!("card{i}"), &format!("r{i}")))
            .collect();
        assert_eq!(group_folds(&examples, 5, 1), group_folds(&examples, 5, 1));
        assert_ne!(group_folds(&examples, 5, 1), group_folds(&examples, 5, 2));
    }
}
