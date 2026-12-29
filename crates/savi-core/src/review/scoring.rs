use super::{
    apply_expected_review, retrievability, DepthWeights, ImplicitEffect,
    PairState, DAY_MS,
};
use crate::wordvalue::{EncounterModel, WordValue};

/// Horizon the comprehension objective evaluates at.
///
/// Chosen by sweeping H over end-to-end 90-day simulations, not by taste. The
/// metric is the share of words PASSED on their first review that are ever
/// reviewed again on a later day — production measures 6%, the shipped rule
/// reproduces 5% in simulation, and this objective reaches 64% at 90 days
/// against 26-29% at 14-30 days.
pub const REVIEW_HORIZON_DAYS: f64 = 90.0;

/// Passive occurrences enumerated when taking the expectation over `K`.
/// Beyond a couple of dozen in a window a card is saturated, so the remaining
/// probability mass is assigned the last value rather than truncated away.
#[cfg(test)]
pub(super) const PASSIVE_K_MAX: usize = 24;

/// Everything the comprehension objective needs beyond the card itself.
///
/// Bundled rather than passed as five more arguments: `assemble_session`
/// already takes eight, and these five always travel together.
pub struct SessionScoring<'a> {
    /// Per-lemma occurrence rate in the learner's own material.
    pub values: &'a WordValue,
    /// The learner's trailing tokens-per-day, which turns a rate into an
    /// expected count over the horizon.
    pub tokens_per_day: f64,
    pub horizon_days: f64,
    pub model: EncounterModel,
    pub weights: DepthWeights,
    /// Drop cards that are not yet DUE from the ranked half — Anki's rule,
    /// `retrievability >= DESIRED_RETENTION` means "not at risk yet".
    ///
    /// The objective already scores such a card low, because there is little
    /// retrievability left to gain. What it does not do is score it ZERO: gain
    /// is multiplied by the word's value, so a very frequent word with a tiny
    /// gain can still outrank a rare word with a large one. Measured, that put
    /// **24% of every session** into cards the learner was in no danger of
    /// forgetting — time they experience, correctly, as waste.
    ///
    /// A hard gate rather than a scoring tweak because "not due" is a
    /// constraint, not a preference: reviewing early also *harms* the schedule,
    /// since FSRS grants less stability the higher retrievability was.
    ///
    /// **The exploration slice is deliberately exempt** (it is partitioned off
    /// before this applies). SV-23 draws it uniformly *including* words the
    /// model is confident about, precisely because those are the beliefs no
    /// ranked selection would ever test. Gating it would restore the closed
    /// loop that slice exists to break.
    ///
    /// `false` for callers that must describe every candidate rather than
    /// choose between them — the word list and the backlog histogram.
    pub require_due: bool,
}

impl<'a> SessionScoring<'a> {
    /// Production defaults: the shipped encounter model and depth weights, the
    /// swept horizon.
    pub fn new(values: &'a WordValue, tokens_per_day: f64) -> Self {
        Self {
            values,
            tokens_per_day,
            horizon_days: REVIEW_HORIZON_DAYS,
            model: EncounterModel::default(),
            weights: DepthWeights::default(),
            require_due: true,
        }
    }

    /// Rank every candidate, due or not. For the word list and the backlog
    /// histogram, which must cover the whole vocabulary rather than pick from
    /// it. Never for a session.
    pub fn including_not_due(mut self) -> Self {
        self.require_due = false;
        self
    }
}

/// Scores cards by **expected comprehension gained**, memoising the expensive
/// part.
///
/// The objective is `C(t) = Σ_w p_w · R_w(t)` — the chance a random token of
/// the learner's material is understood — so one review slot is worth that
/// sum's derivative:
///
/// ```text
/// gain_w = p_w · ( E[R_w(H) | reviewed now] − E[R_w(H) | not reviewed] )
/// ```
///
/// The value term and the retention term MULTIPLY because comprehension is a
/// probability-weighted sum; adding them would review a word you already know
/// perfectly for being frequent, and a worthless word for having a large gain.
///
/// Both branches carry the passive exposure the word gets anyway — the term a
/// conventional SRS has no need for, because in savi listening moves memory.
/// They differ only in whether a review happens now, so the comparison sits on
/// one window with one exposure model and is well-signed.
pub struct GainScorer {
    now_ms: i64,
    horizon_ms: i64,
    horizon_days: f64,
    tokens_per_day: f64,
    model: EncounterModel,
    /// Depth weights with the bare (unaided) terms scaled by
    /// `passive_efficacy`, used ONLY inside the counterfactual branches.
    passive_weights: DepthWeights,
}

impl GainScorer {
    pub fn new(now_ms: i64, scoring: &SessionScoring) -> Self {
        let eff = scoring.model.passive_efficacy;
        let w = scoring.weights;
        Self {
            now_ms,
            horizon_ms: (scoring.horizon_days * DAY_MS as f64) as i64,
            horizon_days: scoring.horizon_days,
            tokens_per_day: scoring.tokens_per_day,
            model: scoring.model,
            passive_weights: DepthWeights {
                bare_read: w.bare_read * eff,
                bare_heard: w.bare_heard * eff,
                bare_relisten: w.bare_relisten * eff,
                ..w
            },
        }
    }

    /// R at the horizon after exactly `k` passive occurrences, k = 0..=K_MAX.
    ///
    /// Occurrences land on a **fixed cadence** `H·i/(K_MAX+1)`, so entry `k` is
    /// entry `k−1` plus one more effect and the whole table costs `K_MAX`
    /// updates instead of `ΣK`. This is a deliberate change of model, made in
    /// SV-48 and worth stating plainly:
    ///
    /// The previous scheme placed `k` occurrences at `H·j/(k+1)`, j = 1..=k —
    /// the mean order statistics of `k` uniforms, i.e. the *correct* placement
    /// for a Poisson process conditioned on exactly `k` arrivals. It is the
    /// better model. It is also `O(k)` per entry and so `O(K²)` per table,
    /// which is what made a show simulation cost 4.3e9 FSRS updates and blew
    /// through Firebase's 60s proxy cap (SV-48). A deterministic cadence is
    /// the price paid for `O(K)`.
    ///
    /// What actually changes: the two schemes agree at `k = K_MAX` (both fill
    /// the horizon) and diverge most at small `k`, where an occurrence now
    /// arrives early in the horizon rather than in the middle of it. Gains
    /// shift accordingly, so sessions select differently than they did before
    /// SV-48. That was signed off as a modelling decision, not slipped in as
    /// an optimisation.
    ///
    /// Still deliberately NOT memoised on a quantised card key. An earlier
    /// draft did exactly that, sharing one table across cards of a similar
    /// shape — and it silently broke determinism, because the table a group
    /// shared was whichever card populated it first, i.e. `HashMap` iteration
    /// order. The session stopped being reproducible from
    /// `(deck, now_ms, seed)`, which is a property this module documents and
    /// the cloud relies on for its day-stable sessions.
    pub(super) fn table(&self, state: &PairState) -> Vec<f64> {
        let at_h = self.now_ms + self.horizon_ms;
        let effect = ImplicitEffect::Reinforce {
            weight: self.passive_weights.bare_read,
            full_anchor_reset: false,
            difficulty_step: 0.0,
            scale_by_retrievability: true,
        };
        let mut out = Vec::with_capacity(PASSIVE_K_MAX + 1);
        out.push(retrievability(state, at_h));
        let mut s = *state;
        for k in 1..=PASSIVE_K_MAX {
            s.apply_effect(
                effect,
                self.now_ms
                    + self.horizon_ms * k as i64 / (PASSIVE_K_MAX as i64 + 1),
            );
            out.push(retrievability(&s, at_h));
        }
        out
    }

    /// Expected comprehension gained by reviewing this card now.
    pub fn gain(&self, state: &PairState, rate: f64) -> f64 {
        let lambda =
            self.model
                .lambda(rate, self.tokens_per_day, self.horizon_days);
        let mu = self.model.mean_scale * lambda;
        let mut post = *state;
        apply_expected_review(&mut post, self.now_ms);
        let reviewed = self.table(&post);
        let skipped = self.table(state);

        let (mut e_rev, mut e_skip, mut mass) = (0.0, 0.0, 0.0);
        for k in 0..=PASSIVE_K_MAX {
            let p = self.model.pmf(k, mu);
            e_rev += p * reviewed[k];
            e_skip += p * skipped[k];
            mass += p;
        }
        // Mass above K_MAX: both branches are saturated there, so assigning it
        // the last value is exact to the precision that matters and keeps the
        // two branches consistent with each other.
        let tail = (1.0 - mass).max(0.0);
        e_rev += tail * reviewed[PASSIVE_K_MAX];
        e_skip += tail * skipped[PASSIVE_K_MAX];

        (e_rev - e_skip) * rate
    }
}
