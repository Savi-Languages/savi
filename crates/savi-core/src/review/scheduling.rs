use super::DAY_MS;

/// FSRS-4.5 pre-trained default weights (open-spaced-repetition defaults,
/// fitted on large public Anki review datasets). w0..w3 are the initial
/// stabilities per first grade; the rest parameterize the D/S update loop.
/// Per-user optimization is future work — see
/// docs/learning/review-algorithm.md.
pub const FSRS_WEIGHTS: [f64; 17] = [
    0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474,
    0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755,
];

/// Forgetting-curve shape (FSRS-4.5): R(t) = (1 + FACTOR·t/S)^DECAY, chosen
/// so R(S) = 0.9 — stability is "days until retrievability decays to 90%".
const DECAY: f64 = -0.5;

const FACTOR: f64 = 19.0 / 81.0;

/// Per-card FSRS memory state (derived by replay, never stored).
#[derive(
    Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize,
)]
pub struct PairState {
    /// Stability: days until retrievability decays to 90%.
    pub stability: f64,
    /// Difficulty in [1, 10].
    pub difficulty: f64,
    /// Last reinforcement instant the forgetting curve decays from.
    pub anchor_ms: i64,
    /// Explicit reviewer ratings folded into this state.
    pub reviews: u32,
}

/// Retrievability of a state at `now_ms` — the probability of successful
/// recall, decaying along the FSRS-4.5 power curve from the anchor.
pub fn retrievability(state: &PairState, now_ms: i64) -> f64 {
    let elapsed_days =
        ((now_ms - state.anchor_ms).max(0)) as f64 / DAY_MS as f64;
    (1.0 + FACTOR * elapsed_days / state.stability.max(0.1)).powf(DECAY)
}

#[cfg(test)]
pub(super) fn initial_stability(rating: u8) -> f64 {
    FSRS_WEIGHTS[(rating.clamp(1, 4) - 1) as usize].max(0.1)
}

#[cfg(test)]
pub(super) fn initial_difficulty(rating: u8) -> f64 {
    let g = rating.clamp(1, 4) as f64;
    (FSRS_WEIGHTS[4] - (g - 3.0) * FSRS_WEIGHTS[5]).clamp(1.0, 10.0)
}

fn next_difficulty(d: f64, rating: u8) -> f64 {
    let g = rating.clamp(1, 4) as f64;
    let shifted = d - FSRS_WEIGHTS[6] * (g - 3.0);
    // Mean reversion toward D0(Easy) keeps difficulty from saturating.
    (FSRS_WEIGHTS[7] * initial_difficulty(4)
        + (1.0 - FSRS_WEIGHTS[7]) * shifted)
        .clamp(1.0, 10.0)
}

/// FSRS-4.5 stability-increase factor for a successful review at
/// retrievability `r`. > 1; → 1 as r → 1 (the built-in spacing effect: a
/// just-seen card gains ~nothing).
#[cfg(test)]
pub(super) fn stability_increase(s: f64, d: f64, r: f64, rating: u8) -> f64 {
    let hard_penalty = if rating == 2 { FSRS_WEIGHTS[15] } else { 1.0 };
    let easy_bonus = if rating == 4 { FSRS_WEIGHTS[16] } else { 1.0 };
    1.0 + FSRS_WEIGHTS[8].exp()
        * (11.0 - d)
        * s.max(0.1).powf(-FSRS_WEIGHTS[9])
        * ((FSRS_WEIGHTS[10] * (1.0 - r)).exp() - 1.0)
        * hard_penalty
        * easy_bonus
}

/// Post-lapse stability (rating = Again). Always ≤ the current stability.
#[cfg(test)]
pub(super) fn lapse_stability(s: f64, d: f64, r: f64) -> f64 {
    let sf = FSRS_WEIGHTS[11]
        * d.powf(-FSRS_WEIGHTS[12])
        * ((s + 1.0).powf(FSRS_WEIGHTS[13]) - 1.0)
        * (FSRS_WEIGHTS[14] * (1.0 - r)).exp();
    sf.clamp(0.1, s.max(0.1))
}

/// What a non-graded event does to a card's memory state.
///
/// Introduced when hover-gloss stopped being reinforcement (2026-08-18): the
/// two shapes share all of [`LemmaCards::touch`]'s sense routing and none of
/// its arithmetic, so the fork belongs in the payload rather than in a ninth
/// boolean argument.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum ImplicitEffect {
    /// Fractional Good-review growth — the shape every passive encounter had
    /// before hover-gloss was split out.
    Reinforce {
        weight: f64,
        full_anchor_reset: bool,
        difficulty_step: f64,
        scale_by_retrievability: bool,
    },
    /// Fraction `lambda` of an "Again". Only a hover held past
    /// [`HOVER_LAPSE_MIN_DWELL_MS`] earns this.
    Lapse { lambda: f64 },
}

impl PairState {
    /// Seed state for a card first met through a passive encounter (no grade
    /// observed): `seed_stability` days, medium difficulty.
    ///
    /// `seed_stability` was hard-coded to `initial_stability(1)` until SV-23
    /// found it to be the dominant term in predictions about passively-met
    /// words — see `DepthWeights::passive_seed_stability`.
    pub(super) fn seeded_at(at_ms: i64, seed_stability: f64) -> Self {
        Self {
            stability: seed_stability.max(0.01),
            difficulty: initial_difficulty(3),
            anchor_ms: at_ms,
            reviews: 0,
        }
    }

    /// Full FSRS-4.5 update from an explicit grade.
    pub(super) fn apply_review(&mut self, rating: u8, at_ms: i64) {
        if self.reviews == 0 {
            // First graded review replaces the encounter-seeded guess with
            // the grade-derived initial state (standard FSRS first review).
            self.stability = initial_stability(rating);
            self.difficulty = initial_difficulty(rating);
        } else {
            let r = retrievability(self, at_ms);
            self.difficulty = next_difficulty(self.difficulty, rating);
            self.stability = if rating == 1 {
                lapse_stability(self.stability, self.difficulty, r)
            } else {
                self.stability
                    * stability_increase(
                        self.stability,
                        self.difficulty,
                        r,
                        rating,
                    )
            };
        }
        self.anchor_ms = at_ms;
        self.reviews += 1;
    }

    /// Depth-weighted implicit reinforcement: fractional Good-review
    /// stability growth; anchor reset full or partial; difficulty untouched
    /// unless `difficulty_step` > 0 (hover).
    pub(super) fn apply_implicit(
        &mut self,
        weight: f64,
        full_anchor_reset: bool,
        difficulty_step: f64,
        at_ms: i64,
        scale_by_retrievability: bool,
    ) {
        if at_ms <= self.anchor_ms {
            return; // out-of-order or duplicate-instant event: no decay elapsed
        }
        let r = retrievability(self, at_ms);
        // A bare exposure is a retrieval we did not observe. `r` is the
        // model's own estimate that it succeeded, so it is the honest
        // multiplier — the same one the anchor uses below.
        //
        // Note the resulting curve is deliberately humped rather than
        // monotonic: `stability_increase` shrinks toward 1 as r → 1, so a word
        // you certainly knew gains little (there was nothing to strengthen),
        // and a word you certainly didn't gains little (you probably never
        // retrieved it). The credit peaks in between, where the retrieval was
        // both effortful and probably successful.
        let effective = if scale_by_retrievability {
            weight * r
        } else {
            weight
        };
        let sinc = stability_increase(self.stability, self.difficulty, r, 3);
        self.stability *= 1.0 + effective * (sinc - 1.0);
        if difficulty_step > 0.0 {
            // Fraction of the "Again" D-step: Again shifts D by +2·w6.
            self.difficulty = (self.difficulty
                + difficulty_step * 2.0 * FSRS_WEIGHTS[6])
                .clamp(1.0, 10.0);
        }
        if full_anchor_reset {
            self.anchor_ms = at_ms;
        } else {
            // Bare exposure: the clock resets only with probability ≈ R that
            // the user actually retrieved the meaning — move the anchor
            // toward now by that fraction.
            self.anchor_ms += ((at_ms - self.anchor_ms) as f64 * r) as i64;
        }
    }

    /// A hover held long enough to be a real lookup: `lambda` of an "Again".
    ///
    /// Stability moves toward the value an explicit rating-1 would produce —
    /// the SAME [`lapse_stability`] the graded path uses, so λ = 1 is exactly a
    /// lapse and λ = 0 is exactly no change — and difficulty rises by the same
    /// fraction of the Again step. The anchor resets fully: unlike a bare
    /// encounter there is no doubt the word was processed, since the user
    /// asked for its meaning.
    ///
    /// `reviews` is deliberately NOT incremented. This is an encounter, not a
    /// graded review: counting it would let a hover masquerade as a rating in
    /// [`ReviewObservation`], and the trainer would then be fitting the depth
    /// weights against a label derived from the very signal they weight.
    pub(super) fn apply_hover_lapse(&mut self, lambda: f64, at_ms: i64) {
        if at_ms <= self.anchor_ms {
            return; // out-of-order or duplicate-instant event
        }
        let r = retrievability(self, at_ms);
        let lapsed = lapse_stability(self.stability, self.difficulty, r);
        self.stability =
            (self.stability + lambda * (lapsed - self.stability)).max(0.01);
        self.difficulty =
            (self.difficulty + lambda * 2.0 * FSRS_WEIGHTS[6]).clamp(1.0, 10.0);
        self.anchor_ms = at_ms;
    }

    pub(super) fn apply_effect(&mut self, effect: ImplicitEffect, at_ms: i64) {
        match effect {
            ImplicitEffect::Reinforce {
                weight,
                full_anchor_reset,
                difficulty_step,
                scale_by_retrievability,
            } => self.apply_implicit(
                weight,
                full_anchor_reset,
                difficulty_step,
                at_ms,
                scale_by_retrievability,
            ),
            ImplicitEffect::Lapse { lambda } => {
                self.apply_hover_lapse(lambda, at_ms)
            }
        }
    }
}

/// Retention target used to size the backlog (FSRS's desired-retention
/// convention).
pub const DESIRED_RETENTION: f64 = 0.9;

/// Stability (days) at which a card counts as **mature** — Anki's own line,
/// and the same number savi already applies to imported Anki cards
/// (`vocab::MATURE_INTERVAL_DAYS`). Anki's rule is `interval >= 21 days`, and
/// under FSRS-4.5 at [`DESIRED_RETENTION`] the interval equals the stability,
/// so the two predicates coincide. Re-stated here rather than imported so the
/// scheduler doesn't depend on the bucket module.
pub const MATURE_STABILITY_DAYS: f64 =
    crate::vocab::MATURE_INTERVAL_DAYS as f64;

/// Expected post-review stability if the card is reviewed at `at_ms`:
/// success-weighted between the Good-success update and the Again lapse.
/// This is the "benefit" term of the urgency model.
pub fn expected_post_review_stability(state: &PairState, at_ms: i64) -> f64 {
    let r = retrievability(state, at_ms);
    let success = state.stability
        * stability_increase(state.stability, state.difficulty, r, 3);
    let fail = lapse_stability(state.stability, state.difficulty, r);
    r * success + (1.0 - r) * fail
}

/// Urgency = benefit(review now) − benefit(review at the expected alternate
/// time). T_alt point-estimates the wait under random selection:
/// backlog/(throughput·2). (Exact EV over the wait distribution is future
/// work — Jensen's inequality note in docs/learning/review-algorithm.md.)
pub fn urgency(state: &PairState, now_ms: i64, t_alt_ms: i64) -> f64 {
    expected_post_review_stability(state, now_ms)
        - expected_post_review_stability(state, t_alt_ms.max(now_ms))
}

/// Deterministic expected-value review update — the simulation's stand-in for
/// [`PairState::apply_review`] when the grade is not observed (SV-30 show
/// simulation). Mirrors `apply_review`'s two branches, weighted by the
/// retrieval probability `r` at `at_ms`:
///
/// - first graded review (`reviews == 0`): the real update *replaces* the
///   encounter-seeded state with the grade's initial state, so the expectation
///   blends the Good and Again initial states rather than running the
///   seasoned-card formulas;
/// - otherwise: stability becomes [`expected_post_review_stability`] (the same
///   r-weighted success/lapse blend the urgency model already uses, computed
///   from the pre-update difficulty), and difficulty the r-weighted blend of
///   the Good and Again difficulty updates.
///
/// Anchor and review-count bookkeeping match a real review.
pub fn apply_expected_review(state: &mut PairState, at_ms: i64) {
    let r = retrievability(state, at_ms);
    if state.reviews == 0 {
        state.stability =
            r * initial_stability(3) + (1.0 - r) * initial_stability(1);
        state.difficulty =
            r * initial_difficulty(3) + (1.0 - r) * initial_difficulty(1);
    } else {
        state.stability = expected_post_review_stability(state, at_ms);
        state.difficulty = r * next_difficulty(state.difficulty, 3)
            + (1.0 - r) * next_difficulty(state.difficulty, 1);
    }
    state.anchor_ms = at_ms;
    state.reviews += 1;
}

/// The instant a state's retrievability decays to [`DESIRED_RETENTION`] — the
/// moment the card joins the backlog, and the "due" a word list shows.
///
/// Inverts the forgetting curve: R(t) = (1 + FACTOR·t/S)^DECAY = 0.9 solves to
/// t = S·(0.9^(1/DECAY) − 1)/FACTOR days. With FSRS-4.5's constants that
/// simplifies to exactly `t = S` — stability IS the 90%-retention interval —
/// but it is written out rather than hardcoded so retuning DECAY/FACTOR can't
/// silently leave this behind.
pub fn due_at_ms(state: &PairState) -> i64 {
    let t_days = state.stability.max(0.1)
        * (DESIRED_RETENTION.powf(1.0 / DECAY) - 1.0)
        / FACTOR;
    state.anchor_ms + (t_days * DAY_MS as f64) as i64
}
