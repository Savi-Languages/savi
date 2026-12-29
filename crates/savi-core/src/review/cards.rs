use super::{
    normalize_sense_key, retrievability, Deck, DepthWeights, Direction,
    ImplicitEffect, PairState,
};
use std::collections::HashMap;

/// Sense key of the placeholder pair that accumulates bare-only history for a
/// lemma before any gloss label has been seen. Never presented directly: at
/// session time it triggers fallback gloss generation, and its state seeds
/// the first real pair (word-form familiarity transfers).
pub const UNKNOWN_SENSE: &str = "";

/// One card of a lemma: its per-sense states in one direction.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct LemmaCards {
    /// sense_key → state.
    pub senses: HashMap<String, PairState>,
    /// sense_key → encounters attributed (proficiency weights).
    pub exposure: HashMap<String, u64>,
    /// sense_key → the most recent raw label seen for that sense.
    pub labels: HashMap<String, String>,
}

impl LemmaCards {
    /// Route an implicit event to its sense pair(s); seed states on first
    /// contact, seeding new real senses from the UNKNOWN_SENSE placeholder so
    /// pre-gloss word-form familiarity transfers. Crate-visible for the SV-30
    /// simulation, which replays the fold's cross-direction review touch.
    pub(crate) fn touch(
        &mut self,
        sense: Option<&str>,
        label: Option<&str>,
        effect: ImplicitEffect,
        at_ms: i64,
        seed_stability: f64,
    ) {
        match sense {
            Some(raw) => {
                let key = normalize_sense_key(raw);
                if let Some(l) = label {
                    self.labels.insert(key.clone(), l.trim().to_string());
                }
                *self.exposure.entry(key.clone()).or_default() += 1;
                let seed = self.seed_for(&key, at_ms, seed_stability);
                let state = self.senses.entry(key).or_insert(seed);
                state.apply_effect(effect, at_ms);
            }
            None => {
                // Bare: no sense info — reinforce every known pair, or the
                // placeholder when none exist yet.
                if self.senses.is_empty() {
                    self.senses.insert(
                        UNKNOWN_SENSE.to_string(),
                        PairState::seeded_at(at_ms, seed_stability),
                    );
                    *self
                        .exposure
                        .entry(UNKNOWN_SENSE.to_string())
                        .or_default() += 1;
                    return;
                }
                for (key, state) in self.senses.iter_mut() {
                    *self.exposure.entry(key.clone()).or_default() += 1;
                    state.apply_effect(effect, at_ms);
                }
            }
        }
    }

    pub(super) fn review(
        &mut self,
        sense_key: &str,
        gloss: &str,
        rating: u8,
        at_ms: i64,
        seed_stability: f64,
    ) {
        let key = Self::review_key(sense_key, gloss);
        self.labels.insert(key.clone(), gloss.trim().to_string());
        *self.exposure.entry(key.clone()).or_default() += 1;
        let seed = self.seed_for(&key, at_ms, seed_stability);
        let state = self.senses.entry(key).or_insert(seed);
        state.apply_review(rating, at_ms);
    }

    fn seed_for(
        &self,
        key: &str,
        at_ms: i64,
        seed_stability: f64,
    ) -> PairState {
        self.prior_state_for(key)
            .unwrap_or_else(|| PairState::seeded_at(at_ms, seed_stability))
    }

    /// The state a review of `key` will actually update, or `None` when the
    /// card has no history at all.
    ///
    /// `None` is the signal SV-23's trainer needs: with no prior state,
    /// [`Self::seed_for`] hands back a state anchored at *now*, so
    /// retrievability is exactly 1.0 — a structural artifact, not a
    /// prediction, and a lapse against it would contribute a near-infinite
    /// log-loss. Written as the one source of truth for both, so the trainer's
    /// notion of "prior state" cannot drift from the scheduler's.
    pub(crate) fn prior_state_for(&self, key: &str) -> Option<PairState> {
        if let Some(state) = self.senses.get(key) {
            return Some(*state);
        }
        if key != UNKNOWN_SENSE {
            // Word-form familiarity transfers from the bare-only placeholder.
            if let Some(placeholder) = self.senses.get(UNKNOWN_SENSE) {
                return Some(*placeholder);
            }
        }
        None
    }

    /// The sense key a [`ReviewEvent`] resolves to — the same normalization
    /// [`Self::review`] applies, exposed so the trainer can look up the
    /// pre-review state without duplicating the rule.
    pub(crate) fn review_key(sense_key: &str, gloss: &str) -> String {
        normalize_sense_key(if sense_key.is_empty() {
            gloss
        } else {
            sense_key
        })
    }

    /// Has a MEANING ever been presented for this card — a glossed or
    /// hover-glossed encounter carrying its label, or a graded review? Bare
    /// exposure only ever creates the [`UNKNOWN_SENSE`] placeholder, so a card
    /// whose senses are placeholder-only has been *heard*, never *understood*.
    ///
    /// The distinction matters because retrievability describes a memory's
    /// decay — and a form-meaning memory that was never formed has nothing to
    /// decay. A bare-only card's high `retrievability` says "you heard this
    /// recently", not "you know what it means"; the founder's report was five
    /// words suppressed as ~100% recall that he could not understand, all of
    /// them heard minutes earlier with no gloss ever shown. Callers deciding
    /// whether a learner KNOWS a word (the gloss decision) must gate on this;
    /// callers measuring familiarity or scheduling review need not.
    pub fn meaning_presented(&self) -> bool {
        self.senses.keys().any(|k| k != UNKNOWN_SENSE)
    }

    /// The presentable senses: real ones when any exist (placeholder hidden),
    /// capped to the top `cap` by exposure count.
    pub fn presentable_senses(&self, cap: usize) -> Vec<(&str, &PairState)> {
        let mut real: Vec<(&str, &PairState)> = self
            .senses
            .iter()
            .filter(|(k, _)| k.as_str() != UNKNOWN_SENSE)
            .map(|(k, s)| (k.as_str(), s))
            .collect();
        if real.is_empty() {
            return self
                .senses
                .get(UNKNOWN_SENSE)
                .map(|s| vec![(UNKNOWN_SENSE, s)])
                .unwrap_or_default();
        }
        real.sort_by(|a, b| {
            let ea = self.exposure.get(a.0).copied().unwrap_or(0);
            let eb = self.exposure.get(b.0).copied().unwrap_or(0);
            eb.cmp(&ea).then_with(|| a.0.cmp(b.0))
        });
        real.truncate(cap);
        real
    }
}

/// Max senses presented per word — the issue's "double- or triple-card".
pub const SENSE_CAP: usize = 3;

/// One simulated watch occurrence of `lemma` at `at_ms` — the exact
/// Bare-context path of [`Deck::fold`]: both directions, `bare` weight scaled
/// by retrievability, partial anchor move, seeding the [`UNKNOWN_SENSE`]
/// placeholder on first contact. Surface/form bookkeeping (`encountered_as`,
/// `surface_case`) is skipped — the simulation never prompts with a form.
pub fn apply_watch_exposure(
    deck: &mut Deck,
    lemma: &str,
    at_ms: i64,
    weights: &DepthWeights,
) {
    for dir in [Direction::Comprehension, Direction::Production] {
        let cards = deck.cards.entry((lemma.to_string(), dir)).or_default();
        // `bare_read`: the simulation models WATCHING a show, which is the
        // on-screen unaided case.
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: weights.bare_read,
                full_anchor_reset: false,
                difficulty_step: 0.0,
                scale_by_retrievability: true,
            },
            at_ms,
            weights.passive_seed_stability,
        );
    }
}

/// One simulated GLOSSED watch occurrence — the fold's Glossed-context
/// dynamics (`glossed` weight, full anchor reset, no retrievability
/// discount: the meaning was handed over, restudy is certain). The one
/// deviation from the fold: a real glossed encounter addresses the sense its
/// label named, but the simulation has no gloss text, so the touch goes
/// through the sense-less path (every existing sense, or the placeholder).
pub fn apply_glossed_exposure(
    deck: &mut Deck,
    lemma: &str,
    at_ms: i64,
    weights: &DepthWeights,
) {
    for dir in [Direction::Comprehension, Direction::Production] {
        let cards = deck.cards.entry((lemma.to_string(), dir)).or_default();
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: weights.glossed,
                full_anchor_reset: true,
                difficulty_step: 0.0,
                scale_by_retrievability: false,
            },
            at_ms,
            weights.passive_seed_stability,
        );
    }
}

/// One lemma's slice of [`proficiency_map`]: exposure-weighted mean
/// retrievability of its comprehension senses, 0.0 for a lemma the deck has
/// never met. The simulation's known-% accumulator calls this per corpus
/// token, so it avoids materializing the full map every simulated day.
pub fn recall_probability(deck: &Deck, lemma: &str, now_ms: i64) -> f64 {
    let Some(cards) = deck
        .cards
        .get(&(lemma.to_string(), Direction::Comprehension))
    else {
        return 0.0;
    };
    let mut num = 0.0f64;
    let mut den = 0.0f64;
    for (key, state) in cards.senses.iter() {
        let w = (cards.exposure.get(key).copied().unwrap_or(0) + 1) as f64;
        num += w * retrievability(state, now_ms);
        den += w;
    }
    if den > 0.0 {
        num / den
    } else {
        0.0
    }
}
