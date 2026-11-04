//! SV-45: what a word is **worth** to this learner, and how much passive
//! exposure it will get whether or not it is reviewed.
//!
//! Two quantities the review objective needs and [`crate::review`] should not
//! own:
//!
//! - [`WordValue`] — the posterior mean rate at which a lemma occurs in the
//!   learner's own material. A Dirichlet prior taken from the static frequency
//!   list, updated by what they actually watched.
//! - [`EncounterModel`] — how that rate turns into a *distribution* over the
//!   number of passive occurrences in a window, plus how much each occurrence
//!   is credited with.
//!
//! Both are pure functions of already-folded projections. Neither is stored.

use std::collections::HashMap;

use crate::vocab::LemmaAgg;

/// Dirichlet prior strength, in pseudo-tokens: how much of the learner's own
/// material it takes before their data outweighs the frequency list.
///
/// 10_000 was chosen against a measured failure, not by taste. A learner
/// watching a single show whose character names and jargon are 10% of on-screen
/// tokens gives those words 4.8% of review slots at a prior strength of 1_000,
/// and **0.0%** at 10_000. The prior is what stops a thin watch history
/// electing show-specific junk as high-value vocabulary.
pub const DEFAULT_PRIOR_STRENGTH: f64 = 10_000.0;

/// Per-lemma occurrence rate in the learner's material, as a Bayesian
/// posterior mean:
///
/// ```text
/// p̂_w = (m·q_w + c_w) / (m + n)
/// ```
///
/// `q_w` is the static frequency list's estimate (the prior), `c_w` the
/// learner's own observations, `m` the prior strength in pseudo-tokens.
///
/// **`c_w` counts distinct exposure DAYS, not raw occurrences.** One episode
/// saying a character's name forty times is one day of evidence, not forty —
/// the standard document-frequency correction. It is also the only guard
/// against sample skew for a language with no frequency list, where
/// the prior is flat and carries no information: day-counting alone halves the
/// slots such junk captures.
pub struct WordValue {
    /// lemma → distinct exposure days.
    counts: HashMap<String, u64>,
    /// Σ counts — the posterior denominator's data term.
    total: f64,
    prior_strength: f64,
    /// Normalising constant for the Zipf prior over the list's length.
    harmonic: f64,
    list_len: f64,
    lang: String,
}

impl WordValue {
    /// Build from the vocabulary aggregates the cloud already folds beside the
    /// deck (`savi_cloud::routes::projections`), so this costs one pass and no
    /// extra query. **This is the production path**: it counts distinct
    /// exposure days.
    pub fn from_aggregates(
        lang: &str,
        aggs: &HashMap<String, LemmaAgg>,
        prior_strength: f64,
    ) -> Self {
        let counts = aggs
            .iter()
            .filter_map(|(lemma, agg)| match agg.exposure_days.len() as u64 {
                0 => None,
                days => Some((lemma.clone(), days)),
            })
            .collect();
        Self::from_counts(lang, counts, prior_strength)
    }

    /// The primitive: `counts` is per-lemma evidence in whatever unit the
    /// caller has.
    ///
    /// Prefer distinct exposure DAYS ([`Self::from_aggregates`]). Raw
    /// occurrence counts are accepted for callers that have nothing better —
    /// the SV-30 show simulation reads the deck, which stores occurrences —
    /// but they let one bursty episode speak forty times, which is exactly the
    /// skew day-counting exists to damp.
    pub fn from_counts(
        lang: &str,
        counts: HashMap<String, u64>,
        prior_strength: f64,
    ) -> Self {
        let total: f64 = counts.values().map(|c| *c as f64).sum();
        let list_len = crate::frequency::len(lang).unwrap_or(0) as f64;
        let harmonic = if list_len >= 1.0 {
            // Σ 1/r over the list, so the Zipf prior sums to 1.
            (1..=(list_len as usize)).map(|r| 1.0 / r as f64).sum()
        } else {
            0.0
        };
        Self {
            counts,
            total,
            prior_strength: prior_strength.max(0.0),
            harmonic,
            list_len,
            lang: lang.to_string(),
        }
    }

    /// The prior `q_w`: Zipf over the static list's rank, or a flat prior when
    /// the language has no list.
    ///
    /// The flat case is not a special path — it is the same formula with an
    /// uninformative prior, so the posterior degenerates to a Lidstone-smoothed
    /// empirical rate. Unsupported languages therefore work on day one; they
    /// are simply uninformed until enough material accumulates.
    fn prior(&self, lemma: &str) -> f64 {
        if self.list_len < 1.0 || self.harmonic <= 0.0 {
            // No list: uniform over everything we have ever seen, floored so a
            // never-encountered lemma is not impossible.
            return 1.0 / (self.counts.len().max(1) as f64);
        }
        match crate::frequency::rank(&self.lang, lemma) {
            Some(r) => 1.0 / ((r as f64 + 1.0) * self.harmonic),
            // Off the list entirely: the mass a rank just past its end would
            // carry. Small, but never zero — an unlisted word the learner
            // clearly meets should still be able to earn value from data.
            None => 1.0 / (self.list_len * self.harmonic),
        }
    }

    /// Posterior mean occurrence rate for `lemma`, in [0, 1].
    pub fn rate(&self, lemma: &str) -> f64 {
        let c = self.counts.get(lemma).copied().unwrap_or(0) as f64;
        (self.prior_strength * self.prior(lemma) + c)
            / (self.prior_strength + self.total).max(1e-9)
    }

    /// Distinct exposure days observed in total — the posterior's `n`.
    pub fn observed_days(&self) -> f64 {
        self.total
    }
}

/// How a word's occurrence rate becomes a distribution over passive
/// occurrences in a window, and what each occurrence is worth.
///
/// Occurrences are **negative-binomial, not Poisson**. Fitted on the real
/// Spanish log (4,789 words, 14-day window): dispersion `r = 0.706` against a
/// Poisson log-likelihood of −13,410 versus −9,158. Watching is bursty — words
/// arrive clumped by episode and topic — and the consequence is zero-inflation
/// exactly where it matters: of words predicted to occur 0.5–2 times, **81%
/// received none at all**. Using the mean would tell the scheduler those words
/// are being maintained when most of them are not.
#[derive(
    Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub struct EncounterModel {
    /// Scale on the predicted mean: the learner watches somewhat less than
    /// their trailing rate implies. Fitted (`c`).
    pub mean_scale: f64,
    /// Negative-binomial dispersion. **Deliberately not scaled by the
    /// horizon.** Aggregating independent windows would add the size parameter,
    /// but real watching is correlated week to week — one show for a fortnight
    /// — so linear scaling understates the zeros at long horizons in a known
    /// direction. Holding it fixed is the opposite bound; the truth is between
    /// and the log is not yet long enough to distinguish them. For a scheduler
    /// the loss is asymmetric: under-trusting passive maintenance costs a few
    /// redundant reviews, over-trusting costs forgotten words.
    pub dispersion: f64,
    /// Fraction of its usual depth weight a passive occurrence is credited
    /// with **inside the counterfactual**.
    ///
    /// This is a different quantity from `mean_scale`, and conflating them was
    /// a real error. The count forecast is roughly accurate (measured ≈0.6 on
    /// the log). What is not accurate is the *effect*: SV-23 measured observed
    /// recall FLAT across encounter counts (0–2, 3–4, 5–7 all ≈0.42), so the
    /// depth weights over-credit what hearing a word does. That belongs here,
    /// on the effect, not on the count.
    pub passive_efficacy: f64,
}

impl EncounterModel {
    /// The hand-anchored vector: a Poisson-ish, fully-trusted model. Kept so
    /// the fitted values below are a reviewable departure from a stated
    /// default rather than anonymous constants — the same two-vector contract
    /// [`crate::review::DepthWeights`] uses.
    pub const ANCHORED: Self = Self {
        mean_scale: 1.0,
        dispersion: 1e6,
        passive_efficacy: 1.0,
    };

    /// P(K = k) for a negative binomial with mean `mu` and dispersion `r`.
    ///
    /// Computed by the recurrence `P(k) = P(k−1)·(k−1+r)/k·(mu/(r+mu))` rather
    /// than through log-gamma, so savi-core needs no special-function
    /// dependency and the small `k` this is used at stay exact.
    pub fn pmf(&self, k: usize, mu: f64) -> f64 {
        let mu = mu.max(1e-12);
        let r = self.dispersion.max(1e-9);
        let ratio = mu / (r + mu);
        let mut p = (r / (r + mu)).powf(r);
        for i in 1..=k {
            p *= (i as f64 - 1.0 + r) / i as f64 * ratio;
        }
        p
    }

    /// Expected passive occurrences of a word over `horizon_days`, given the
    /// learner's token rate and the word's posterior occurrence rate.
    pub fn lambda(
        &self,
        rate: f64,
        tokens_per_day: f64,
        horizon_days: f64,
    ) -> f64 {
        (rate * tokens_per_day * horizon_days).max(0.0)
    }
}

/// Shape of `data/encounter_model.json`. Only `model` is read; `provenance`
/// documents the fit and is deserialized as opaque JSON.
#[derive(serde::Deserialize)]
struct ActiveModelFile {
    model: EncounterModel,
}

static ACTIVE_MODEL: std::sync::LazyLock<EncounterModel> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str::<ActiveModelFile>(include_str!(
            "../data/encounter_model.json"
        ))
        .map(|f| f.model)
        .unwrap_or(EncounterModel::ANCHORED)
    });

impl Default for EncounterModel {
    fn default() -> Self {
        *ACTIVE_MODEL
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn agg(days: &[i64]) -> LemmaAgg {
        LemmaAgg {
            exposure_days: days.iter().copied().collect::<BTreeSet<i64>>(),
            exposures: days.len() as u64 * 10,
            ..Default::default()
        }
    }

    #[test]
    fn a_thin_history_defers_to_the_frequency_list() {
        // One day of a rare word should not outrank a common word the learner
        // has not happened to meet yet: with n << m the prior dominates.
        let mut aggs = HashMap::new();
        aggs.insert("murciélago".to_string(), agg(&[1]));
        let v = WordValue::from_aggregates("es", &aggs, DEFAULT_PRIOR_STRENGTH);
        assert!(
            v.rate("de") > v.rate("murciélago"),
            "a top-frequency word the learner has not met should still outrank \
             a rare one met once: de={} murcielago={}",
            v.rate("de"),
            v.rate("murciélago")
        );
    }

    #[test]
    fn enough_own_material_overrides_the_prior() {
        // Same rare word, now met on 400 distinct days: the data wins.
        let mut aggs = HashMap::new();
        aggs.insert(
            "murciélago".to_string(),
            agg(&(0..400).collect::<Vec<_>>()),
        );
        let v = WordValue::from_aggregates("es", &aggs, 100.0);
        assert!(
            v.rate("murciélago") > v.rate("de"),
            "400 days of evidence should beat the list"
        );
    }

    #[test]
    fn exposure_days_are_counted_not_occurrences() {
        // 40 occurrences on one day and 1 occurrence on one day are the SAME
        // evidence. `exposures` differs; only `exposure_days` is read.
        let mut a = HashMap::new();
        a.insert(
            "x".to_string(),
            LemmaAgg {
                exposures: 40,
                ..agg(&[7])
            },
        );
        let mut b = HashMap::new();
        b.insert(
            "x".to_string(),
            LemmaAgg {
                exposures: 1,
                ..agg(&[7])
            },
        );
        let va = WordValue::from_aggregates("es", &a, DEFAULT_PRIOR_STRENGTH);
        let vb = WordValue::from_aggregates("es", &b, DEFAULT_PRIOR_STRENGTH);
        assert_eq!(va.rate("x"), vb.rate("x"));
    }

    #[test]
    fn a_language_with_no_list_still_produces_rates() {
        // An unsupported language must degenerate, not divide by zero or
        // return nothing.
        let mut aggs = HashMap::new();
        aggs.insert("猫".to_string(), agg(&[1, 2, 3]));
        aggs.insert("犬".to_string(), agg(&[1]));
        let v = WordValue::from_aggregates("xx", &aggs, 10.0);
        assert!(v.rate("猫") > 0.0 && v.rate("猫").is_finite());
        assert!(
            v.rate("猫") > v.rate("犬"),
            "own data must still discriminate"
        );
        assert!(
            v.rate("未知").is_finite(),
            "an unseen lemma must not be NaN"
        );
    }

    #[test]
    fn japanese_frequency_prior_prefers_common_vocabulary() {
        let v = WordValue::from_counts(
            "ja",
            HashMap::new(),
            DEFAULT_PRIOR_STRENGTH,
        );
        for common in ["言う", "思う", "見る", "する", "食べる", "行く"]
        {
            assert!(
                v.rate(common) > v.rate("畜産"),
                "Japanese frequency should prefer common {common} over \
                 rare 畜産"
            );
        }
    }

    #[test]
    fn rates_are_probabilities() {
        let mut aggs = HashMap::new();
        for i in 0..50 {
            aggs.insert(format!("w{i}"), agg(&[i]));
        }
        let v = WordValue::from_aggregates("es", &aggs, DEFAULT_PRIOR_STRENGTH);
        for i in 0..50 {
            let r = v.rate(&format!("w{i}"));
            assert!((0.0..=1.0).contains(&r), "rate out of range: {r}");
        }
    }

    #[test]
    fn the_encounter_pmf_is_a_distribution() {
        let m = EncounterModel {
            mean_scale: 0.635,
            dispersion: 0.706,
            passive_efficacy: 0.25,
        };
        for mu in [0.1_f64, 1.0, 5.0, 20.0] {
            let mass: f64 = (0..400).map(|k| m.pmf(k, mu)).sum();
            assert!((mass - 1.0).abs() < 1e-6, "mass {mass} for mu={mu}");
            let mean: f64 = (0..400).map(|k| k as f64 * m.pmf(k, mu)).sum();
            assert!(
                (mean - mu).abs() < 1e-3 * mu.max(1.0),
                "mean {mean} for mu={mu}"
            );
        }
    }

    #[test]
    fn the_fit_predicts_far_more_zeros_than_poisson() {
        // The whole reason for a negative binomial. At mu = 1 a Poisson says
        // 37% get nothing; the fitted model says far more, and the real log
        // said 81%.
        let fitted = EncounterModel {
            mean_scale: 0.635,
            dispersion: 0.706,
            passive_efficacy: 0.25,
        };
        let poisson = EncounterModel::ANCHORED;
        assert!(
            fitted.pmf(0, 1.0) > poisson.pmf(0, 1.0) + 0.15,
            "fitted P(0)={} vs poisson P(0)={}",
            fitted.pmf(0, 1.0),
            poisson.pmf(0, 1.0)
        );
    }

    #[test]
    fn the_shipped_model_parses() {
        // A malformed data file silently falls back to ANCHORED, which would
        // quietly restore full trust in passive exposure. Pin that the shipped
        // file actually loads.
        let m = EncounterModel::default();
        assert_ne!(
            m,
            EncounterModel::ANCHORED,
            "data/encounter_model.json did not parse"
        );
        assert!(m.passive_efficacy > 0.0 && m.passive_efficacy <= 1.0);
        assert!(m.dispersion > 0.0);
    }
}
