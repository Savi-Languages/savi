//! SV-23: deciding which weights the data is entitled to move.
//!
//! # The problem
//!
//! Ten parameters, but the log only carries real evidence about two or three
//! of them. A free parameter *always* lowers training loss — it can fit noise
//! if there is nothing else to fit — so "the loss went down" is not evidence
//! that a weight should move. Left unchecked, the optimizer assigns confident
//! nonsense to `hoverGlossed` (91 supporting encounters) and we ship it.
//!
//! # The rule
//!
//! Summed log-loss IS a negative log-likelihood, so we can use the standard
//! test for nested models. M₀ pins θᵢ at its anchored value; M₁ frees it. M₁
//! contains M₀, so LL₁ ≥ LL₀ always. Wilks' theorem says that when θᵢ
//! genuinely does not matter,
//!
//! ```text
//! 2 · (LL₁ − LL₀) ~ χ²(1)
//! ```
//!
//! so an improvement bigger than the χ² critical value is evidence the
//! parameter earns its freedom. The bar is fixed in nats and therefore
//! self-scaling: as the log grows, real effects accumulate enough likelihood
//! to clear it, and noise still does not.
//!
//! Two caveats, stated rather than buried:
//!
//! - The parameters are **bounded**, and Wilks assumes an interior optimum. At
//!   a boundary the null is a 50:50 mixture of χ²(0) and χ²(1) (Chernoff 1954),
//!   so using the plain critical value makes the test conservative — it pins
//!   slightly more than strictly necessary. Erring toward a literature-anchored
//!   default is the right direction to err.
//! - Forward greedy selection is **not guaranteed optimal** when parameters
//!   interact. At ten parameters the cost of being wrong is small and the
//!   procedure is explainable, which matters more here than optimality.

use savi_core::review::{DepthWeights, DEPTH_WEIGHT_COUNT};

use super::optim::{minimize, Fit};

/// χ²(1) critical values. `2·ΔLL` must exceed one of these for a parameter to
/// be freed.
///
/// `UNCORRECTED` is the textbook p = 0.05 bar. `BONFERRONI` divides that alpha
/// across all ten tests (p = 0.005) — without it, running ten tests at 5% gives
/// roughly a 40% chance of at least one false positive, and a false positive
/// here means shipping a weight fitted to noise.
pub const CHI2_1DF_UNCORRECTED: f64 = 3.841;
pub const CHI2_1DF_BONFERRONI: f64 = 7.879;

/// Tuning for the inner optimizer. Deliberately modest: forward selection runs
/// up to 55 fits, so per-fit budget multiplies.
#[derive(Debug, Clone, Copy)]
pub struct SearchBudget {
    pub random_samples: usize,
    pub starts: usize,
    pub max_evals_per_start: usize,
    pub seed: u64,
}

impl Default for SearchBudget {
    fn default() -> Self {
        Self {
            random_samples: 150,
            starts: 3,
            max_evals_per_start: 400,
            seed: 20_260_731,
        }
    }
}

/// One parameter's verdict.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ParameterVerdict {
    pub name: &'static str,
    pub anchored: f64,
    pub fitted: f64,
    pub freed: bool,
    /// Log-likelihood this parameter bought at the moment its fate was
    /// decided — for a freed parameter, the round it was freed in; for a
    /// pinned one, the FINAL round, where it lost.
    ///
    /// Deliberately not the best gain it ever showed. A parameter can look
    /// decisive in round 1 and worthless in round 3 because a stronger
    /// parameter freed ahead of it already explained the same variance;
    /// reporting the round-1 number would show a pinned parameter sitting
    /// above the bar, which reads as a bug in the selector.
    pub delta_log_likelihood: f64,
    /// `2·ΔLL`, the quantity compared against χ².
    pub chi2: f64,
    /// Kept examples whose card had prior evidence of this kind. Diagnostic
    /// only — it explains a verdict, it never makes one.
    pub support: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Selection {
    pub weights: DepthWeights,
    pub verdicts: Vec<ParameterVerdict>,
    pub baseline_log_likelihood: f64,
    pub final_log_likelihood: f64,
    pub threshold: f64,
    pub threshold_uncorrected: f64,
    pub evaluations: usize,
}

impl Selection {
    pub fn freed(&self) -> Vec<&'static str> {
        self.verdicts
            .iter()
            .filter(|v| v.freed)
            .map(|v| v.name)
            .collect()
    }
    pub fn pinned(&self) -> Vec<&'static str> {
        self.verdicts
            .iter()
            .filter(|v| !v.freed)
            .map(|v| v.name)
            .collect()
    }
}

/// Fit a chosen subset of parameters, holding the rest at `base`.
///
/// The optimizer works in the reduced space of the free parameters only —
/// searching ten dimensions to move two is wasted budget, and the extra
/// dimensions add local minima that make the search worse, not just slower.
pub fn fit_subset(
    log_likelihood: &mut impl FnMut(DepthWeights) -> f64,
    base: DepthWeights,
    free: &[usize],
    budget: SearchBudget,
) -> (DepthWeights, f64, usize) {
    if free.is_empty() {
        return (base, log_likelihood(base), 1);
    }
    let base_arr = base.to_array();
    let bounds: Vec<(f64, f64)> =
        free.iter().map(|&i| DepthWeights::BOUNDS[i]).collect();
    let warm: Vec<f64> = free.iter().map(|&i| base_arr[i]).collect();

    let expand = |x: &[f64]| {
        let mut arr = base_arr;
        for (slot, &i) in x.iter().zip(free.iter()) {
            arr[i] = *slot;
        }
        DepthWeights::from_array(arr)
    };

    // The optimizer minimizes; likelihood is maximized. One negation, here.
    let mut objective = |x: &[f64]| -log_likelihood(expand(x));
    let Fit {
        x,
        loss,
        evaluations,
    } = minimize(
        &mut objective,
        &bounds,
        &warm,
        budget.random_samples,
        budget.starts,
        budget.max_evals_per_start,
        // Vary the seed with the subset so two different subsets do not
        // explore the identical random cloud.
        budget
            .seed
            .wrapping_add(free.iter().map(|i| 1u64 << i).sum::<u64>()),
    );
    (expand(&x), -loss, evaluations)
}

/// Forward stepwise selection under the likelihood-ratio test.
///
/// Starts with every parameter pinned at `DepthWeights::ANCHORED`, then
/// repeatedly asks which single still-pinned parameter buys the most
/// log-likelihood when freed alongside those already free. The best candidate
/// is freed if it clears the χ² bar; otherwise the procedure stops, because no
/// weaker candidate can clear a bar the strongest one missed.
pub fn forward_select(
    mut log_likelihood: impl FnMut(DepthWeights) -> f64,
    support: &std::collections::HashMap<&'static str, usize>,
    budget: SearchBudget,
    threshold: f64,
) -> Selection {
    let anchored = DepthWeights::ANCHORED;
    let baseline_ll = log_likelihood(anchored);

    let mut free: Vec<usize> = Vec::new();
    let mut current = anchored;
    let mut current_ll = baseline_ll;
    let mut evaluations = 1usize;
    // Per-parameter gain at the moment its fate was decided. Overwritten each
    // round for still-pinned parameters, then frozen when one is freed — see
    // `ParameterVerdict::delta_log_likelihood`.
    let mut decisive_gain = [0.0f64; DEPTH_WEIGHT_COUNT];

    loop {
        let mut best: Option<(usize, DepthWeights, f64)> = None;
        for i in 0..DEPTH_WEIGHT_COUNT {
            if free.contains(&i) {
                continue;
            }
            let mut trial = free.clone();
            trial.push(i);
            trial.sort_unstable();
            let (w, ll, evals) =
                fit_subset(&mut log_likelihood, current, &trial, budget);
            evaluations += evals;
            decisive_gain[i] = ll - current_ll;
            if best.as_ref().is_none_or(|(_, _, best_ll)| ll > *best_ll) {
                best = Some((i, w, ll));
            }
        }
        let Some((i, w, ll)) = best else { break };
        let chi2 = 2.0 * (ll - current_ll);
        if chi2 <= threshold {
            break;
        }
        free.push(i);
        free.sort_unstable();
        current = w;
        current_ll = ll;
    }

    let anchored_arr = anchored.to_array();
    let fitted_arr = current.to_array();
    let verdicts = (0..DEPTH_WEIGHT_COUNT)
        .map(|i| {
            let name = DepthWeights::NAMES[i];
            ParameterVerdict {
                name,
                anchored: anchored_arr[i],
                fitted: fitted_arr[i],
                freed: free.contains(&i),
                delta_log_likelihood: decisive_gain[i],
                chi2: 2.0 * decisive_gain[i],
                support: support.get(name).copied().unwrap_or(0),
            }
        })
        .collect();

    Selection {
        weights: current,
        verdicts,
        baseline_log_likelihood: baseline_ll,
        final_log_likelihood: current_ll,
        threshold,
        threshold_uncorrected: CHI2_1DF_UNCORRECTED,
        evaluations,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn no_support() -> HashMap<&'static str, usize> {
        HashMap::new()
    }

    /// A synthetic likelihood in which exactly ONE parameter matters. Peaked
    /// at `glossed = 0.03`, and completely flat in the other nine.
    fn one_real_parameter(strength: f64) -> impl FnMut(DepthWeights) -> f64 {
        move |w: DepthWeights| -strength * (w.glossed - 0.03).powi(2)
    }

    #[test]
    fn a_parameter_with_real_signal_is_freed_and_moves() {
        let sel = forward_select(
            one_real_parameter(50_000.0),
            &no_support(),
            SearchBudget::default(),
            CHI2_1DF_BONFERRONI,
        );
        assert_eq!(sel.freed(), vec!["glossed"], "verdicts: {:?}", sel.freed());
        assert!(
            (sel.weights.glossed - 0.03).abs() < 5e-3,
            "got {}",
            sel.weights.glossed
        );
    }

    #[test]
    fn parameters_with_no_signal_stay_pinned_at_anchored() {
        let sel = forward_select(
            one_real_parameter(50_000.0),
            &no_support(),
            SearchBudget::default(),
            CHI2_1DF_BONFERRONI,
        );
        let anchored = DepthWeights::ANCHORED;
        assert_eq!(sel.weights.bare_read, anchored.bare_read);
        assert_eq!(sel.weights.hover_glossed, anchored.hover_glossed);
        assert_eq!(
            sel.weights.cross_from_production,
            anchored.cross_from_production
        );
        assert_eq!(
            sel.weights.hover_difficulty_step,
            anchored.hover_difficulty_step
        );
        assert_eq!(sel.pinned().len(), DEPTH_WEIGHT_COUNT - 1);
    }

    #[test]
    fn a_flat_likelihood_frees_nothing() {
        // Nothing to learn: every parameter must stay at its anchored value.
        let sel = forward_select(
            |_| -1.0,
            &no_support(),
            SearchBudget::default(),
            CHI2_1DF_BONFERRONI,
        );
        assert!(sel.freed().is_empty(), "freed {:?}", sel.freed());
        assert_eq!(sel.weights, DepthWeights::ANCHORED);
    }

    #[test]
    fn a_signal_too_weak_for_the_bar_is_pinned_but_reports_its_near_miss() {
        // Strength chosen so the achievable gain lands between the
        // uncorrected bar (1.92 nats) and the Bonferroni bar (3.94 nats).
        let strength = 3.0 / (DepthWeights::ANCHORED.glossed - 0.03f64).powi(2);
        let sel = forward_select(
            one_real_parameter(strength),
            &no_support(),
            SearchBudget::default(),
            CHI2_1DF_BONFERRONI,
        );
        assert!(sel.freed().is_empty(), "should not clear the corrected bar");
        let v = sel.verdicts.iter().find(|v| v.name == "glossed").unwrap();
        assert!(
            v.chi2 > CHI2_1DF_UNCORRECTED && v.chi2 <= CHI2_1DF_BONFERRONI,
            "near-miss must be reported, got chi2 = {}",
            v.chi2
        );
    }

    #[test]
    fn two_real_parameters_are_both_found() {
        let sel = forward_select(
            |w: DepthWeights| {
                -20_000.0
                    * ((w.glossed - 0.04).powi(2)
                        + (w.bare_read - 0.35).powi(2))
            },
            &no_support(),
            SearchBudget::default(),
            CHI2_1DF_BONFERRONI,
        );
        let mut freed = sel.freed();
        freed.sort_unstable();
        assert_eq!(freed, vec!["bareRead", "glossed"]);
        assert!((sel.weights.glossed - 0.04).abs() < 5e-3);
        assert!((sel.weights.bare_read - 0.35).abs() < 5e-3);
    }

    #[test]
    fn fitting_never_reduces_the_likelihood_below_anchored() {
        // The warm start guarantees this: the search always evaluates where we
        // already are, so it cannot return something worse.
        let sel = forward_select(
            |w: DepthWeights| -((w.glossed - 0.03).powi(2) * 900.0),
            &no_support(),
            SearchBudget::default(),
            CHI2_1DF_BONFERRONI,
        );
        assert!(sel.final_log_likelihood >= sel.baseline_log_likelihood - 1e-9);
    }
}
