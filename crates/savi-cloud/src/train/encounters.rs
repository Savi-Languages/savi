//! SV-45: fit the **encounter model** — how often a word the learner has met
//! will be met again, and how sure of that we should be.
//!
//! The review objective's counterfactual branch asks "if I do NOT review this
//! card, how much passive exposure keeps it alive?". That is a forecasting
//! question about observed data, so unlike the depth weights it needs no
//! ground-truth ratings: predict each word's occurrences over the next `H`
//! days from its history, then look at what actually arrived.
//!
//! Two parameters come out of it (`savi_core::wordvalue::EncounterModel`):
//!
//! - `mean_scale` — the learner watches somewhat less than their trailing rate
//!   implies. Its maximum-likelihood value is `Σk / Σλ` regardless of the
//!   dispersion, because it is a scale on the mean.
//! - `dispersion` — the negative binomial's `r`. Watching is bursty, so counts
//!   are heavily over-dispersed and the ZEROS are what matter: a word the mean
//!   says is being maintained usually receives nothing at all.
//!
//! `passive_efficacy` is deliberately NOT fitted here. It describes what an
//! encounter DOES, not how many arrive, and its ground truth is review
//! outcomes (SV-23's territory) rather than the encounter stream.

use std::collections::HashMap;

/// One word's forecast against its outcome.
#[derive(Debug, Clone, Copy)]
pub struct Observation {
    /// Predicted occurrences over the window, before `mean_scale`.
    pub lambda: f64,
    /// What actually arrived.
    pub k: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fit {
    pub mean_scale: f64,
    pub dispersion: f64,
    pub words: usize,
    pub log_lik: f64,
    /// Same data under a Poisson (`r → ∞`), for the comparison that justifies
    /// reaching for a negative binomial at all.
    pub poisson_log_lik: f64,
    /// Observed vs predicted P(zero), bucketed by λ — the goodness-of-fit that
    /// actually bears on the scheduler, since zero-inflation is the term the
    /// objective consumes.
    pub zero_bands: Vec<ZeroBand>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ZeroBand {
    pub label: &'static str,
    pub words: usize,
    pub observed_zero: f64,
    pub fitted_zero: f64,
    pub poisson_zero: f64,
}

/// log Γ(x), Lanczos. Local so savi-cloud needs no special-function crate.
fn lgamma(x: f64) -> f64 {
    const G: [f64; 9] = [
        0.999_999_999_999_809_93,
        676.520_368_121_885_1,
        -1259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    if x < 0.5 {
        return (std::f64::consts::PI / (std::f64::consts::PI * x).sin()).ln()
            - lgamma(1.0 - x);
    }
    let x = x - 1.0;
    let mut a = G[0];
    let t = x + 7.5;
    for (i, g) in G.iter().enumerate().skip(1) {
        a += g / (x + i as f64);
    }
    0.5 * (2.0 * std::f64::consts::PI).ln() + (x + 0.5) * t.ln() - t + a.ln()
}

fn nb_lpmf(k: f64, mu: f64, r: f64) -> f64 {
    let mu = mu.max(1e-12);
    lgamma(k + r) - lgamma(r) - lgamma(k + 1.0)
        + r * (r / (r + mu)).ln()
        + k * (mu / (r + mu)).ln()
}

fn poisson_lpmf(k: f64, mu: f64) -> f64 {
    let mu = mu.max(1e-12);
    k * mu.ln() - mu - lgamma(k + 1.0)
}

/// Maximum-likelihood fit of `(mean_scale, dispersion)`.
pub fn fit(obs: &[Observation]) -> Option<Fit> {
    if obs.len() < 100 {
        return None;
    }
    let sum_k: f64 = obs.iter().map(|o| o.k).sum();
    let sum_l: f64 = obs.iter().map(|o| o.lambda).sum();
    if sum_l <= 0.0 {
        return None;
    }
    // For a scale on the mean the score equation gives Σk = Σμ, independent of
    // r — so this is exact rather than a starting point.
    let c = sum_k / sum_l;

    let ll = |r: f64| -> f64 {
        obs.iter().map(|o| nb_lpmf(o.k, c * o.lambda, r)).sum()
    };
    // Ternary search: the NB log-likelihood is unimodal in r.
    let (mut lo, mut hi) = (1e-3_f64, 200.0_f64);
    for _ in 0..300 {
        let a = lo + (hi - lo) / 3.0;
        let b = hi - (hi - lo) / 3.0;
        if ll(a) < ll(b) {
            lo = a;
        } else {
            hi = b;
        }
    }
    let r = 0.5 * (lo + hi);

    let bands: [(f64, f64, &'static str); 5] = [
        (0.0, 0.5, "< 0.5"),
        (0.5, 2.0, "0.5 - 2"),
        (2.0, 10.0, "2 - 10"),
        (10.0, 50.0, "10 - 50"),
        (50.0, f64::INFINITY, "50+"),
    ];
    let zero_bands = bands
        .iter()
        .filter_map(|(lo_b, hi_b, label)| {
            let sel: Vec<&Observation> = obs
                .iter()
                .filter(|o| o.lambda >= *lo_b && o.lambda < *hi_b)
                .collect();
            if sel.is_empty() {
                return None;
            }
            let n = sel.len() as f64;
            Some(ZeroBand {
                label,
                words: sel.len(),
                observed_zero: sel.iter().filter(|o| o.k == 0.0).count() as f64
                    / n,
                fitted_zero: sel
                    .iter()
                    .map(|o| nb_lpmf(0.0, c * o.lambda, r).exp())
                    .sum::<f64>()
                    / n,
                poisson_zero: sel
                    .iter()
                    .map(|o| (-c * o.lambda).exp())
                    .sum::<f64>()
                    / n,
            })
        })
        .collect();

    Some(Fit {
        mean_scale: c,
        dispersion: r,
        words: obs.len(),
        log_lik: ll(r),
        poisson_log_lik: obs
            .iter()
            .map(|o| poisson_lpmf(o.k, c * o.lambda))
            .sum(),
        zero_bands,
    })
}

/// Split a lemma stream at `cut`, and build one observation per word seen
/// before it: what its history predicts for the window after, against what the
/// window actually delivered.
///
/// The prediction is **blind**, as the scheduler's is: it extrapolates the
/// observed token rate rather than being told how much the learner went on to
/// watch. A model told the future volume would score its composition, not the
/// forecast the scheduler actually makes.
pub fn observations(
    stream: &[(String, i64)],
    cut: i64,
    horizon_days: f64,
    prior: impl Fn(&str) -> f64,
    prior_strength: f64,
) -> Vec<Observation> {
    const DAY_MS: f64 = 86_400_000.0;
    let mut before: HashMap<&str, u64> = HashMap::new();
    let mut after: HashMap<&str, u64> = HashMap::new();
    let mut n_before = 0u64;
    let first = match stream.first() {
        Some((_, at)) => *at,
        None => return Vec::new(),
    };
    for (lemma, at) in stream {
        if *at <= cut {
            *before.entry(lemma.as_str()).or_default() += 1;
            n_before += 1;
        } else {
            *after.entry(lemma.as_str()).or_default() += 1;
        }
    }
    let observed_days = ((cut - first) as f64 / DAY_MS).max(1e-9);
    let volume = (n_before as f64 / observed_days) * horizon_days;
    before
        .iter()
        .map(|(lemma, c)| {
            let p_hat = (prior_strength * prior(lemma) + *c as f64)
                / (prior_strength + n_before as f64);
            Observation {
                lambda: p_hat * volume,
                k: after.get(*lemma).copied().unwrap_or(0) as f64,
            }
        })
        .collect()
}

pub fn report(fit: &Fit, horizon_days: f64) -> String {
    let mut s = String::new();
    s.push_str(&format!(
        "\n== encounter model (SV-45), H = {horizon_days:.0}d, {} words ==\n",
        fit.words
    ));
    s.push_str(&format!(
        "  mean_scale c = {:.3}\n  dispersion r = {:.3}\n",
        fit.mean_scale, fit.dispersion
    ));
    s.push_str(&format!(
        "  log-likelihood {:.0}  (Poisson {:.0}, so over-dispersion is worth \
             {:.0} nats)\n",
        fit.log_lik,
        fit.poisson_log_lik,
        fit.log_lik - fit.poisson_log_lik
    ));
    s.push_str(
        "\n  P(zero occurrences), which is the term the objective consumes:\n",
    );
    s.push_str(&format!(
        "  {:>10} {:>7} {:>10} {:>10} {:>10}\n",
        "lambda", "words", "observed", "fitted", "Poisson"
    ));
    for b in &fit.zero_bands {
        s.push_str(&format!(
            "  {:>10} {:>7} {:>9.0}% {:>9.0}% {:>9.0}%\n",
            b.label,
            b.words,
            100.0 * b.observed_zero,
            100.0 * b.fitted_zero,
            100.0 * b.poisson_zero
        ));
    }
    s.push_str(
        "\n  A single-dispersion negative binomial misfits both tails — it \n\
         \x20 under-predicts zeros at low lambda and over-predicts them at \
          high.\n\
         \x20 Read the low-lambda row first: that is the band the reviewer \
          competes\n\
         \x20 over, and the one the mean would lie about.\n",
    );
    s.push_str(
        "\n  NOT fitted here: `passive_efficacy`. It describes what an \
         encounter\n\
         \x20 DOES, not how many arrive, and its ground truth is review \
          outcomes.\n\
         \x20 See docs/learning/review-algorithm.md.\n",
    );
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic NB sample via inverse CDF, so the recovery test does not
    /// depend on a random number generator.
    fn sample(mu: f64, r: f64, u: f64) -> f64 {
        let mut acc = 0.0;
        for k in 0..2000 {
            acc += nb_lpmf(k as f64, mu, r).exp();
            if acc >= u {
                return k as f64;
            }
        }
        2000.0
    }

    #[test]
    fn the_fit_recovers_parameters_it_generated() {
        let (true_c, true_r) = (0.7_f64, 0.8_f64);
        let mut obs = Vec::new();
        let mut x = 12_345u64;
        for i in 0..4000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let u = (x >> 11) as f64 / (1u64 << 53) as f64;
            let lambda = 0.2 + (i % 40) as f64;
            obs.push(Observation {
                lambda,
                k: sample(true_c * lambda, true_r, u),
            });
        }
        let f = fit(&obs).expect("enough observations");
        assert!((f.mean_scale - true_c).abs() < 0.08, "c = {}", f.mean_scale);
        assert!((f.dispersion - true_r).abs() < 0.2, "r = {}", f.dispersion);
    }

    #[test]
    fn over_dispersed_data_beats_poisson_and_poisson_data_does_not() {
        // Bursty counts: the negative binomial must win clearly.
        let mut bursty = Vec::new();
        let mut x = 999u64;
        for i in 0..2000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let u = (x >> 11) as f64 / (1u64 << 53) as f64;
            let lambda = 1.0 + (i % 10) as f64;
            bursty.push(Observation {
                lambda,
                k: sample(lambda, 0.5, u),
            });
        }
        let f = fit(&bursty).unwrap();
        assert!(
            f.log_lik - f.poisson_log_lik > 50.0,
            "over-dispersed data should prefer NB by a wide margin, got {:.1}",
            f.log_lik - f.poisson_log_lik
        );

        // Genuinely Poisson counts: r should run large, so the two agree.
        let mut tame = Vec::new();
        for i in 0..2000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let u = (x >> 11) as f64 / (1u64 << 53) as f64;
            let lambda = 1.0 + (i % 10) as f64;
            tame.push(Observation {
                lambda,
                k: sample(lambda, 5000.0, u),
            });
        }
        let g = fit(&tame).unwrap();
        assert!(
            g.dispersion > 20.0,
            "Poisson data should push r high, got {}",
            g.dispersion
        );
    }

    #[test]
    fn too_little_data_refuses_rather_than_inventing_a_number() {
        let obs: Vec<Observation> = (0..40)
            .map(|i| Observation {
                lambda: 1.0,
                k: (i % 3) as f64,
            })
            .collect();
        assert!(fit(&obs).is_none());
    }

    #[test]
    fn a_blind_forecast_does_not_peek_at_future_volume() {
        // Two streams identical before the cut, differing only in how much the
        // learner watched after it. The PREDICTION must be the same in both.
        let mk = |after_n: usize| -> Vec<(String, i64)> {
            let mut v: Vec<(String, i64)> = (0..100)
                .map(|i| ("a".to_string(), 1_700_000_000_000 + i * 3_600_000))
                .collect();
            for i in 0..after_n {
                v.push((
                    "a".to_string(),
                    1_700_000_000_000 + 400 * 3_600_000 + i as i64 * 1000,
                ));
            }
            v
        };
        let cut = 1_700_000_000_000 + 200 * 3_600_000;
        let a = observations(&mk(5), cut, 14.0, |_| 0.001, 1000.0);
        let b = observations(&mk(500), cut, 14.0, |_| 0.001, 1000.0);
        assert_eq!(a.len(), 1);
        assert!(
            (a[0].lambda - b[0].lambda).abs() < 1e-12,
            "the forecast peeked at the outcome"
        );
        assert_ne!(
            a[0].k, b[0].k,
            "outcomes should differ, or the test proves nothing"
        );
    }
}
