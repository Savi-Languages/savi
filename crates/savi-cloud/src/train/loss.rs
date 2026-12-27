//! SV-23: the objective, the baselines it must beat, and the calibration table
//! that says *where* it is wrong.

/// Predictions are clamped away from 0 and 1 before taking a log. Without it a
/// single confident miss contributes an infinite loss and the optimizer spends
/// its whole budget appeasing one observation.
const EPS: f64 = 1e-6;

#[derive(Debug, Clone, Copy, Default, serde::Serialize)]
pub struct LossStats {
    pub n: usize,
    /// Mean binary cross-entropy in nats — the quantity being minimized.
    pub log_loss: f64,
    /// Total log-likelihood (= −n · log_loss). What the likelihood-ratio test
    /// compares, since χ² is calibrated against summed evidence, not an
    /// average.
    pub log_likelihood: f64,
    /// Mean squared error of the probability. Reported beside log-loss because
    /// it is bounded and therefore easier to eyeball for sanity.
    pub brier: f64,
    /// Fraction correct at a 0.5 threshold. Not optimized — a well-calibrated
    /// model can lose accuracy to a badly-calibrated one — but a useful smell
    /// test.
    pub accuracy: f64,
    /// Mean predicted recall probability, against `observed_rate`. A large gap
    /// is systematic over/under-confidence.
    pub mean_prediction: f64,
    pub observed_rate: f64,
}

/// Mean binary cross-entropy over (prediction, label) pairs.
///
/// `−(1/n) Σ [ y·ln p + (1−y)·ln(1−p) ]`. This is exactly the negative
/// log-likelihood of the observed pass/fail sequence under the model, which is
/// what lets §4's likelihood-ratio test borrow standard statistics.
pub fn evaluate(preds: &[(f64, bool)]) -> LossStats {
    if preds.is_empty() {
        return LossStats::default();
    }
    let n = preds.len();
    let mut nll = 0.0;
    let mut brier = 0.0;
    let mut correct = 0usize;
    let mut sum_pred = 0.0;
    let mut sum_obs = 0.0;
    for &(p, y) in preds {
        let p = p.clamp(EPS, 1.0 - EPS);
        nll -= if y { p.ln() } else { (1.0 - p).ln() };
        let err = p - if y { 1.0 } else { 0.0 };
        brier += err * err;
        if (p >= 0.5) == y {
            correct += 1;
        }
        sum_pred += p;
        sum_obs += if y { 1.0 } else { 0.0 };
    }
    let nf = n as f64;
    LossStats {
        n,
        log_loss: nll / nf,
        log_likelihood: -nll,
        brier: brier / nf,
        accuracy: correct as f64 / nf,
        mean_prediction: sum_pred / nf,
        observed_rate: sum_obs / nf,
    }
}

/// Log-loss of the constant predictor that always returns the observed pass
/// rate — the entropy of that rate.
///
/// The floor that matters. A model with the entire event history in front of
/// it that cannot beat a single number knows nothing, and no amount of weight
/// tuning is the right response to that.
pub fn base_rate_loss(preds: &[(f64, bool)]) -> LossStats {
    let rate = if preds.is_empty() {
        0.5
    } else {
        preds.iter().filter(|(_, y)| *y).count() as f64 / preds.len() as f64
    };
    let flat: Vec<(f64, bool)> =
        preds.iter().map(|&(_, y)| (rate, y)).collect();
    evaluate(&flat)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CalibrationBin {
    pub lo: f64,
    pub hi: f64,
    pub n: usize,
    pub mean_predicted: f64,
    pub observed: f64,
}

/// Reviews bucketed by predicted recall probability, predicted vs observed.
///
/// Log-loss is one number and says only how wrong the model is. This says
/// where: a row reading `0.8–0.9  predicted 0.85  observed 0.31` is the
/// actionable form of the same information.
pub fn calibration(preds: &[(f64, bool)], bins: usize) -> Vec<CalibrationBin> {
    let mut out = Vec::with_capacity(bins);
    for b in 0..bins {
        let lo = b as f64 / bins as f64;
        let hi = (b + 1) as f64 / bins as f64;
        let inside: Vec<&(f64, bool)> = preds
            .iter()
            .filter(|(p, _)| {
                *p >= lo && (*p < hi || (b + 1 == bins && *p <= hi))
            })
            .collect();
        let n = inside.len();
        out.push(CalibrationBin {
            lo,
            hi,
            n,
            mean_predicted: if n == 0 {
                0.0
            } else {
                inside.iter().map(|(p, _)| *p).sum::<f64>() / n as f64
            },
            observed: if n == 0 {
                0.0
            } else {
                inside.iter().filter(|(_, y)| *y).count() as f64 / n as f64
            },
        });
    }
    out
}

/// Standard error of the MEAN log-loss — `σ/√n` over per-observation losses.
///
/// Used as the ship gate's yardstick: a cross-validated improvement smaller
/// than one standard error of the difference is indistinguishable from noise
/// and must not be adopted.
pub fn log_loss_stderr(preds: &[(f64, bool)]) -> f64 {
    if preds.len() < 2 {
        return f64::INFINITY;
    }
    let losses: Vec<f64> = preds
        .iter()
        .map(|&(p, y)| {
            let p = p.clamp(EPS, 1.0 - EPS);
            if y {
                -p.ln()
            } else {
                -(1.0 - p).ln()
            }
        })
        .collect();
    let n = losses.len() as f64;
    let mean = losses.iter().sum::<f64>() / n;
    let var =
        losses.iter().map(|l| (l - mean).powi(2)).sum::<f64>() / (n - 1.0);
    (var / n).sqrt()
}

/// Standard error of the *paired* difference between two models' log-losses.
///
/// Paired, not independent: both models score the SAME reviews, so their
/// errors are strongly correlated and treating them as two independent samples
/// would inflate the standard error several-fold and hide real improvements.
pub fn paired_diff_stderr(a: &[(f64, bool)], b: &[(f64, bool)]) -> f64 {
    if a.len() != b.len() || a.len() < 2 {
        return f64::INFINITY;
    }
    let per = |p: f64, y: bool| {
        let p = p.clamp(EPS, 1.0 - EPS);
        if y {
            -p.ln()
        } else {
            -(1.0 - p).ln()
        }
    };
    let diffs: Vec<f64> = a
        .iter()
        .zip(b.iter())
        .map(|(&(pa, ya), &(pb, _))| per(pa, ya) - per(pb, ya))
        .collect();
    let n = diffs.len() as f64;
    let mean = diffs.iter().sum::<f64>() / n;
    let var = diffs.iter().map(|d| (d - mean).powi(2)).sum::<f64>() / (n - 1.0);
    (var / n).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn perfect_predictions_cost_almost_nothing() {
        let preds = vec![(1.0, true), (0.0, false), (1.0, true)];
        assert!(evaluate(&preds).log_loss < 1e-5);
    }

    #[test]
    fn confident_and_wrong_is_expensive_but_finite() {
        let preds = vec![(1.0, false)];
        let s = evaluate(&preds);
        assert!(s.log_loss.is_finite(), "clamping must keep the loss finite");
        assert!(s.log_loss > 10.0);
    }

    #[test]
    fn base_rate_loss_is_the_entropy_of_the_rate() {
        // 46.4% recall — the observed rate in the real dataset.
        let mut preds = vec![(0.9, true); 464];
        preds.extend(vec![(0.9, false); 536]);
        let expected = -(0.464f64 * 0.464f64.ln() + 0.536 * 0.536f64.ln());
        assert!((base_rate_loss(&preds).log_loss - expected).abs() < 1e-3);
        assert!((expected - 0.691).abs() < 0.002, "sanity: {expected}");
    }

    #[test]
    fn a_calibrated_model_beats_the_base_rate_and_a_miscalibrated_one_loses() {
        // Half the items are genuinely easy, half genuinely hard, and the model
        // knows which is which.
        let mut good = vec![(0.9, true); 90];
        good.extend(vec![(0.9, false); 10]);
        good.extend(vec![(0.1, true); 10]);
        good.extend(vec![(0.1, false); 90]);
        assert!(evaluate(&good).log_loss < base_rate_loss(&good).log_loss);

        // Same outcomes, confident predictions pointing the wrong way.
        let bad: Vec<(f64, bool)> =
            good.iter().map(|&(p, y)| (1.0 - p, y)).collect();
        assert!(evaluate(&bad).log_loss > base_rate_loss(&bad).log_loss);
    }

    #[test]
    fn calibration_bins_reveal_where_the_model_is_wrong() {
        let mut preds = vec![(0.85, false); 80];
        preds.extend(vec![(0.85, true); 20]);
        let bins = calibration(&preds, 10);
        let hot = bins.iter().find(|b| b.n > 0).unwrap();
        assert_eq!(hot.n, 100);
        assert!((hot.mean_predicted - 0.85).abs() < 1e-9);
        assert!((hot.observed - 0.20).abs() < 1e-9, "overconfident by 0.65");
    }

    #[test]
    fn paired_stderr_is_smaller_than_pretending_the_samples_are_independent() {
        // Two nearly identical models scored on the same items: the paired
        // difference is tiny and its standard error must reflect that.
        let a: Vec<(f64, bool)> = (0..200)
            .map(|i| (0.3 + (i % 7) as f64 * 0.08, i % 3 == 0))
            .collect();
        let b: Vec<(f64, bool)> =
            a.iter().map(|&(p, y)| (p + 0.01, y)).collect();
        let paired = paired_diff_stderr(&a, &b);
        assert!(
            paired < log_loss_stderr(&a),
            "paired {paired} should be tighter"
        );
        assert!(paired > 0.0);
    }
}
