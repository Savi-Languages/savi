//! SV-23: turning an event log into training examples.
//!
//! The dataset is prepared ONCE and then replayed many thousands of times
//! under different weight vectors. Everything that does not depend on the
//! weights — lemmatization, the exclusion decisions, the restriction to
//! reviewed lemmas — is computed here, up front, so the optimizer's inner loop
//! is nothing but the fold.

use std::collections::{HashMap, HashSet};

use savi_core::analyzer::Analyzer;
use savi_core::encounter::TokenEncounter;
use savi_core::review::{
    Deck, DepthWeights, Direction, ReviewEvent, ReviewObservation, Selection,
    HOVER_LAPSE_MIN_DWELL_MS,
};

/// Gap that ends a review sitting. Anything closer is treated as the same
/// session for the purpose of dropping relearning repeats.
pub const SESSION_GAP_MS: i64 = 60 * 60 * 1000;

/// Why a rating did not become a training example. Reported, never silent —
/// if exclusions eat most of the log, that IS the finding.
#[derive(Debug, Clone, Copy, Default, serde::Serialize)]
pub struct Exclusions {
    /// The card had no state before this rating, so retrievability is 1.0 by
    /// construction rather than by inference (see
    /// `ReviewObservation::predicted_r`).
    pub no_prior_state: usize,
    /// A relearning repeat: the same card graded again inside one sitting.
    /// Not an independent trial — it is the same retrieval attempt retried
    /// after the answer was shown, and log-loss assumes independence.
    pub same_session_repeat: usize,
}

impl Exclusions {
    pub fn total(&self) -> usize {
        self.no_prior_state + self.same_session_repeat
    }
}

/// One kept observation, stripped to what the loss and the folds need.
#[derive(Debug, Clone)]
pub struct Example {
    pub review_id: String,
    /// (lemma, sense, direction) — the cross-validation grouping key.
    pub card: (String, String, Direction),
    pub recalled: bool,
    /// Graded reviews already folded into the card. 0 = the card's first
    /// rating, where the pre-review state is purely implicit.
    pub prior_reviews: u32,
}

/// A prepared training set: the events, plus everything weight-independent.
pub struct Dataset {
    lang: String,
    /// Encounters restricted to reviewed lemmas — see [`Self::prepare`].
    encounters: Vec<TokenEncounter>,
    reviews: Vec<ReviewEvent>,
    /// encounter id → lemma, resolved once. The fold's `lemmatize` closure
    /// becomes a hash lookup instead of a fresh analyzer pass per replay.
    lemma_by_encounter: HashMap<String, String>,
    /// Review ids that survive the exclusion rules, in timeline order.
    kept: Vec<Example>,
    kept_ids: HashSet<String>,
    pub exclusions: Exclusions,
    /// Encounters dropped because their lemma is never reviewed (a pure
    /// speed optimization — see [`Self::prepare`]).
    pub encounters_dropped_unreviewed: usize,
}

impl Dataset {
    /// Lemmatize, decide exclusions, and drop events that cannot affect any
    /// observation.
    ///
    /// **The restriction to reviewed lemmas is safe, not a shortcut.** Deck
    /// state is keyed by `(lemma, direction)` and cross-direction
    /// reinforcement stays inside one lemma, so an encounter of a word that is
    /// never reviewed cannot move any prediction. It changes `surface_case`,
    /// `encountered_as` and throughput, none of which the loss reads.
    /// `restriction_is_lossless` asserts this against the unrestricted log.
    pub fn prepare(
        lang: &str,
        encounters: Vec<TokenEncounter>,
        reviews: Vec<ReviewEvent>,
        analyzer: Option<&dyn Analyzer>,
    ) -> Self {
        let mut lemma_by_encounter = HashMap::new();
        for e in &encounters {
            if e.lang != lang {
                continue;
            }
            if let Some(a) = analyzer {
                if let Some(t) =
                    a.reportable_lemmas(&e.surface).into_iter().next()
                {
                    lemma_by_encounter.insert(e.id.clone(), t.lemma);
                }
            }
        }

        let reviewed: HashSet<&str> = reviews
            .iter()
            .filter(|r| r.lang == lang)
            .map(|r| r.lemma.as_str())
            .collect();
        let before = encounters.len();
        let encounters: Vec<TokenEncounter> = encounters
            .into_iter()
            .filter(|e| {
                lemma_by_encounter
                    .get(&e.id)
                    .is_some_and(|l| reviewed.contains(l.as_str()))
            })
            .collect();
        let encounters_dropped_unreviewed = before - encounters.len();

        let mut ds = Self {
            lang: lang.to_string(),
            encounters,
            reviews,
            lemma_by_encounter,
            kept: Vec::new(),
            kept_ids: HashSet::new(),
            exclusions: Exclusions::default(),
            encounters_dropped_unreviewed,
        };
        ds.decide_exclusions();
        ds
    }

    fn lemmatize(
        &self,
    ) -> impl Fn(&TokenEncounter) -> Option<String> + Copy + '_ {
        move |e: &TokenEncounter| self.lemma_by_encounter.get(&e.id).cloned()
    }

    /// Every observation the replay produces under `weights`, kept and dropped
    /// alike.
    pub fn observe(&self, weights: DepthWeights) -> Vec<ReviewObservation> {
        Deck::fold_with_observations(
            &self.lang,
            &self.encounters,
            &self.reviews,
            weights,
            self.lemmatize(),
        )
        .1
    }

    /// Apply the exclusion rules once, under ANCHORED weights.
    ///
    /// Both rules are weight-INDEPENDENT by construction: "had prior state"
    /// depends on whether the sense map has an entry, which the fold populates
    /// regardless of weight values, and the session rule reads only
    /// timestamps. That invariance matters — if the kept set could shift with
    /// θ, the optimizer could lower the loss by quietly discarding the
    /// observations it fits worst. `exclusions_do_not_depend_on_weights`
    /// pins it.
    fn decide_exclusions(&mut self) {
        let obs = self.observe(DepthWeights::ANCHORED);
        let mut last_seen: HashMap<(String, String, Direction), i64> =
            HashMap::new();
        for o in obs {
            let card = o.card_key();
            let same_session = last_seen
                .get(&card)
                .is_some_and(|prev| o.occurred_at_ms - prev < SESSION_GAP_MS);
            last_seen.insert(card.clone(), o.occurred_at_ms);

            if o.predicted_r.is_none() {
                self.exclusions.no_prior_state += 1;
                continue;
            }
            if same_session {
                self.exclusions.same_session_repeat += 1;
                continue;
            }
            self.kept_ids.insert(o.review_id.clone());
            self.kept.push(Example {
                review_id: o.review_id,
                card,
                recalled: o.recalled,
                prior_reviews: o.prior_reviews,
            });
        }
    }

    pub fn examples(&self) -> &[Example] {
        &self.kept
    }

    pub fn n_reviews_total(&self) -> usize {
        self.reviews.iter().filter(|r| r.lang == self.lang).count()
    }

    pub fn n_encounters(&self) -> usize {
        self.encounters.len()
    }

    /// (prediction, label) for every kept example whose id is in `subset`.
    ///
    /// `subset` filters what enters the LOSS, never what enters the REPLAY:
    /// excluded and held-out ratings still update memory state, because they
    /// really happened. Scoring a fold means asking "what would the model have
    /// predicted for these reviews", not "what if these reviews never
    /// occurred".
    pub fn predictions(
        &self,
        weights: DepthWeights,
        subset: Option<&HashSet<String>>,
    ) -> Vec<(f64, bool)> {
        self.observe(weights)
            .into_iter()
            .filter(|o| self.kept_ids.contains(&o.review_id))
            .filter(|o| subset.is_none_or(|s| s.contains(&o.review_id)))
            .filter_map(|o| o.predicted_r.map(|r| (r, o.recalled)))
            .collect()
    }

    pub fn kept_ids(&self) -> &HashSet<String> {
        &self.kept_ids
    }

    /// How many kept examples came from the exploration slice (SV-23), and how
    /// many carry no provenance at all.
    ///
    /// The second number is the honest one for now: every rating predating the
    /// `selection` column is `None`, and `None` means "we do not know how this
    /// card was chosen" — NOT "urgency". The first number is what makes a
    /// trustworthy run possible: until it is large enough to fit against on its
    /// own, every result here describes words the scheduler chose to ask about.
    pub fn selection_counts(&self) -> (usize, usize, usize) {
        let by_id: HashMap<&str, Option<Selection>> = self
            .reviews
            .iter()
            .map(|r| (r.id.as_str(), r.selection))
            .collect();
        let mut exploration = 0;
        let mut urgency = 0;
        let mut unknown = 0;
        for ex in &self.kept {
            match by_id.get(ex.review_id.as_str()).copied().flatten() {
                Some(Selection::Exploration) => exploration += 1,
                Some(Selection::Urgency) => urgency += 1,
                None => unknown += 1,
            }
        }
        (exploration, urgency, unknown)
    }

    /// review id → how many encounters of that lemma preceded the rating.
    ///
    /// The blunt question the model is supposed to answer: does meeting a word
    /// more often actually make you likelier to recall it? If observed recall
    /// is flat across these buckets, the exposure signal is not there to be
    /// learned and no weighting of it can help.
    pub fn prior_exposures(&self) -> HashMap<String, usize> {
        let mut seen: HashMap<&str, usize> = HashMap::new();
        let mut out = HashMap::new();
        let mut timeline: Vec<(
            i64,
            Option<&TokenEncounter>,
            Option<&ReviewEvent>,
        )> = Vec::new();
        for e in &self.encounters {
            timeline.push((e.occurred_at_ms, Some(e), None));
        }
        for r in self.reviews.iter().filter(|r| r.lang == self.lang) {
            timeline.push((r.occurred_at_ms, None, Some(r)));
        }
        timeline.sort_by_key(|(at, _, _)| *at);
        for (_, enc, rev) in timeline {
            if let Some(e) = enc {
                if let Some(l) = self.lemma_by_encounter.get(&e.id) {
                    *seen.entry(l.as_str()).or_default() += 1;
                }
            }
            if let Some(r) = rev {
                out.insert(
                    r.id.clone(),
                    seen.get(r.lemma.as_str()).copied().unwrap_or(0),
                );
            }
        }
        out
    }

    /// Support count per weight: how many kept examples have at least one
    /// encounter of the relevant kind in the card's prior history.
    ///
    /// Purely diagnostic — the pin/free decision is made by the
    /// likelihood-ratio test, not by these counts. They exist so a reader can
    /// see WHY a parameter stayed pinned.
    pub fn support(&self) -> HashMap<&'static str, usize> {
        let mut prior_ctx: HashMap<String, HashSet<&'static str>> =
            HashMap::new();
        let mut counts: HashMap<&'static str, usize> = HashMap::new();
        let mut seen_by_lemma: HashMap<String, HashSet<&'static str>> =
            HashMap::new();

        let mut timeline: Vec<(
            i64,
            Option<&TokenEncounter>,
            Option<&ReviewEvent>,
        )> = Vec::new();
        for e in &self.encounters {
            timeline.push((e.occurred_at_ms, Some(e), None));
        }
        for r in self.reviews.iter().filter(|r| r.lang == self.lang) {
            timeline.push((r.occurred_at_ms, None, Some(r)));
        }
        timeline.sort_by_key(|(at, _, _)| *at);

        for (_, enc, rev) in timeline {
            if let Some(e) = enc {
                let Some(lemma) = self.lemma_by_encounter.get(&e.id) else {
                    continue;
                };
                let name = weight_name_for(e);
                seen_by_lemma.entry(lemma.clone()).or_default().insert(name);
            }
            if let Some(r) = rev {
                let seen =
                    seen_by_lemma.get(&r.lemma).cloned().unwrap_or_default();
                prior_ctx.insert(r.id.clone(), seen);
            }
        }
        for ex in &self.kept {
            if let Some(ctxs) = prior_ctx.get(&ex.review_id) {
                for c in ctxs {
                    *counts.entry(c).or_default() += 1;
                }
            }
        }
        // The cross weights are not driven by encounters at all — they fire
        // when the SIBLING direction is rated, so their support is the number
        // of kept examples whose card was cross-reinforced beforehand.
        let mut cross_from_comp = 0usize;
        let mut cross_from_prod = 0usize;
        let mut rated_dirs: HashMap<(String, String), HashSet<Direction>> =
            HashMap::new();
        let mut ordered: Vec<&ReviewEvent> = self
            .reviews
            .iter()
            .filter(|r| r.lang == self.lang)
            .collect();
        ordered.sort_by_key(|r| r.occurred_at_ms);
        for r in ordered {
            let key = (r.lemma.clone(), r.sense_key.clone());
            let seen = rated_dirs.entry(key.clone()).or_default();
            if self.kept_ids.contains(&r.id) {
                match r.direction {
                    // A comprehension card rated now was cross-reinforced
                    // earlier iff its production sibling had been rated.
                    Direction::Comprehension
                        if seen.contains(&Direction::Production) =>
                    {
                        cross_from_prod += 1
                    }
                    Direction::Production
                        if seen.contains(&Direction::Comprehension) =>
                    {
                        cross_from_comp += 1
                    }
                    _ => {}
                }
            }
            rated_dirs.entry(key).or_default().insert(r.direction);
        }
        counts.insert("crossFromComprehension", cross_from_comp);
        counts.insert("crossFromProduction", cross_from_prod);
        counts.insert(
            "hoverDifficultyStep",
            *counts.get("hoverGlossed").unwrap_or(&0),
        );
        // Every prediction about a passively-met card is anchored on the seed,
        // so its support is the whole kept set — which is exactly why it is the
        // best-identified parameter in the vector.
        counts.insert("passiveSeedStability", self.kept.len());
        for name in DepthWeights::NAMES {
            counts.entry(name).or_insert(0);
        }
        counts
    }
}

/// Which weight an encounter's credit is drawn from — the same routing
/// `Deck::fold` performs, mirrored here for the support diagnostic.
/// Test seam for `synthetic::chat_routing_matches_the_fold`, which pins this
/// against `DepthWeights::bare_for_source`.
#[cfg(test)]
pub(crate) fn weight_name_for_test(e: &TokenEncounter) -> &'static str {
    weight_name_for(e)
}

fn weight_name_for(e: &TokenEncounter) -> &'static str {
    use savi_core::encounter::EncounterContext as C;
    match e.encounter_context {
        // MIRRORS `DepthWeights::bare_for_source`. Two copies of one routing
        // rule is a drift hazard, and it has already bitten once: SV-10 added
        // the chat modalities to the fold and this arm silently kept counting
        // them as `bareRead`, which would have reported four weights as
        // unsupported forever. `chat_routing_matches_the_fold` pins the pair.
        C::Bare => {
            let mut parts = e.source.as_deref().unwrap_or("").split(':');
            match (parts.next(), parts.next()) {
                (Some("ambient"), _) => "bareHeard",
                (Some("episode"), _) => "bareRelisten",
                (Some("chat"), Some("read")) => "chatRead",
                (Some("chat"), Some("heard")) => "chatHeard",
                (Some("chat"), Some("spoken")) => "chatSpoken",
                (Some("chat"), Some("echo")) => "chatEcho",
                (Some("chat"), _) => "chatRead",
                _ => "bareRead",
            }
        }
        C::ReviewAudio => "reviewAudio",
        C::Glossed => "glossed",
        // A hover held past the threshold is folded as a partial "Again", not
        // as reinforcement, so its support belongs to a different parameter.
        // Mirroring the split here is what keeps `hoverDifficultyStep`'s
        // support honest too: that step now applies only to the sub-threshold
        // rows this arm still counts.
        C::HoverGlossed
            if e.hover_dwell_ms
                .is_some_and(|ms| ms >= HOVER_LAPSE_MIN_DWELL_MS) =>
        {
            "hoverLapse"
        }
        C::HoverGlossed => "hoverGlossed",
        C::LineIncidental => "lineIncidental",
        C::ReviewComprehension | C::ReviewProduction => "(review)",
    }
}
