use super::references::push_encounter;
use super::{
    plausible_instant, retrievability, Deck, DepthWeights, Direction,
    EncounterRef, ImplicitEffect, LemmaCards, ReviewEvent, DAY_MS,
    HOVER_LAPSE_MIN_DWELL_MS, PROMPT_AUDIO_WINDOW_MS,
};
use crate::encounter::{EncounterContext, TokenEncounter};
use std::collections::HashMap;

/// One graded review paired with what the model predicted just before it —
/// SV-23's unit of training data.
///
/// There is no feature vector here on purpose. The "features" of this
/// observation are the card's entire prior event history; `predicted_r` is
/// that history compressed through the memory simulator under one particular
/// [`DepthWeights`]. Change the weights and every `predicted_r` changes;
/// `recalled` never does. That asymmetry is the whole fit.
#[derive(Debug, Clone, PartialEq)]
pub struct ReviewObservation {
    pub review_id: String,
    pub lemma: String,
    /// Normalized sense the rating resolved to.
    pub sense_key: String,
    pub direction: Direction,
    pub occurred_at_ms: i64,
    /// Model-predicted recall probability immediately before the rating.
    ///
    /// `None` when the card had no prior state, which is NOT the same as
    /// "predicted 1.0": with nothing to decay from, retrievability is 1.0 by
    /// construction rather than by inference. Such rows carry no information
    /// about the weights and must be excluded from any fit — see
    /// [`LemmaCards::prior_state_for`].
    pub predicted_r: Option<f64>,
    /// Explicit ratings already folded into the card before this one. `0`
    /// marks a card's first rating — the observations where the pre-review
    /// state is built purely from implicit encounters, and therefore the ones
    /// most informative about the depth weights.
    pub prior_reviews: u32,
    pub rating: u8,
    /// The label: `rating >= 2`. Grades 2–4 are all successful recalls in
    /// FSRS's semantics; the grade only modulates the stability update.
    pub recalled: bool,
    /// Stability (days) the prediction was made from. `None` with no prior
    /// state.
    pub stability: Option<f64>,
    /// Days between the card's anchor and this rating.
    ///
    /// Recorded because `predicted_r` is a function of exactly these two
    /// numbers, and when a model is miscalibrated it matters enormously which
    /// one is responsible: an inflated stability is a depth-weight problem,
    /// while a near-zero elapsed time is an ANCHOR problem — and the anchor
    /// reset is not governed by any depth weight (see `apply_implicit`).
    pub elapsed_days: Option<f64>,
}

impl ReviewObservation {
    /// Grouping key for cross-validation — the card, since a card's later
    /// reviews depend on its earlier ones and must not straddle a fold.
    pub fn card_key(&self) -> (String, String, Direction) {
        (self.lemma.clone(), self.sense_key.clone(), self.direction)
    }
}

/// Sources where a reveal is a TAP, and therefore deliberate by construction
/// (SV-10).
///
/// The dwell gate above exists to separate a held hover from a cursor that
/// crossed a word by accident — a distinction a pointing device forces on us
/// and a tap does not have. In a scene the learner reaches for a specific word
/// and asks what it means; there is no accidental variant of that gesture, so
/// there is nothing for a dwell threshold to decide. Requiring one would mean
/// either dropping the clearest failure signal in the log or having the client
/// invent a measurement it never took.
///
/// Routed on the source string for the same reason [`DepthWeights::
/// bare_for_source`] is: it reclassifies an immutable log for free, with no
/// new Level-1 context for an older reader to reject.
#[cfg(test)]
pub(super) fn is_deliberate_reveal(source: Option<&str>) -> bool {
    source.is_some_and(|s| s.starts_with("chat:"))
}

/// The scene a `chat:<modality>:<sceneId>` source names — everything after
/// the modality, so an id containing `:` survives.
fn scene_of(source: Option<&str>) -> &str {
    source
        .and_then(|s| s.splitn(3, ':').nth(2))
        .unwrap_or_default()
}

impl Deck {
    /// Replay one language's streams into per-card states. `lemmatize` maps a
    /// surface encounter to its lemma (`None` drops noise — same seam as
    /// `vocab::report_over`). Events are processed in `occurred_at_ms` order.
    ///
    /// Consumes bare/glossed/hover encounters (implicit) + review events
    /// (full FSRS). `review_*`-context encounters are IGNORED here — they
    /// exist so exposure counting sees reviewer activity; the grade already
    /// carries the update (no double-count).
    pub fn fold(
        lang: &str,
        encounters: &[TokenEncounter],
        reviews: &[ReviewEvent],
        weights: DepthWeights,
        lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
    ) -> Deck {
        let mut deck = Deck::default();
        deck.fold_more(lang, encounters, reviews, weights, lemmatize);
        deck
    }

    /// [`Self::fold`], additionally returning one [`ReviewObservation`] per
    /// graded review: what the model predicted *immediately before* the rating
    /// was applied, beside what the user actually did.
    ///
    /// This is SV-23's training seam, and it is deliberately the SAME replay
    /// production uses rather than a parallel implementation — a trainer that
    /// fits one model while the app ships another is worse than no trainer.
    /// Both entry points run [`Self::fold_more`]; `fold` just drops what it
    /// returns.
    pub fn fold_with_observations(
        lang: &str,
        encounters: &[TokenEncounter],
        reviews: &[ReviewEvent],
        weights: DepthWeights,
        lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
    ) -> (Deck, Vec<ReviewObservation>) {
        let mut deck = Deck::default();
        let observations =
            deck.fold_more(lang, encounters, reviews, weights, lemmatize);
        (deck, observations)
    }

    /// Apply MORE events to an already-folded deck (SV-26's delta path).
    ///
    /// **Precondition: every event here must be at or after the last instant
    /// already folded.** The fold is a replay in `occurred_at_ms` order, and
    /// FSRS is path-dependent — a backdated event must be replayed in its true
    /// position, which means rebuilding. Callers detect that case and re-fold
    /// from scratch rather than calling this; `delta_fold_tests` pins both the
    /// equivalence when the precondition holds and the divergence when it does
    /// not, so the guard stays load-bearing.
    ///
    /// Out-of-order arrival is not hypothetical: an Anki seed import writes
    /// historical events, and a device that was offline pushes a backdated
    /// batch.
    /// Returns the [`ReviewObservation`]s produced by the events applied in
    /// THIS call — SV-23's training seam. Callers that only want the deck
    /// ignore the return value.
    pub fn fold_more(
        &mut self,
        lang: &str,
        encounters: &[TokenEncounter],
        reviews: &[ReviewEvent],
        weights: DepthWeights,
        lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
    ) -> Vec<ReviewObservation> {
        enum Ev<'a> {
            Enc(&'a TokenEncounter, String),
            Rev(&'a ReviewEvent),
        }
        let mut timeline: Vec<(i64, Ev)> = Vec::new();
        for e in encounters.iter().filter(|e| e.lang == lang) {
            if matches!(
                e.encounter_context,
                EncounterContext::ReviewComprehension
                    | EncounterContext::ReviewProduction
            ) {
                continue;
            }
            // A corrupt instant is worse than a missing one: it does not just
            // fail to help, it actively destroys the pair's memory state.
            if !plausible_instant(e.occurred_at_ms) {
                continue;
            }
            let Some(lemma) = lemmatize(e) else { continue };
            timeline.push((e.occurred_at_ms, Ev::Enc(e, lemma)));
        }
        for r in reviews.iter().filter(|r| r.lang == lang) {
            if !plausible_instant(r.occurred_at_ms) {
                continue;
            }
            timeline.push((r.occurred_at_ms, Ev::Rev(r)));
        }
        // Stable sort: same-instant events keep stream order (encounters
        // before reviews only by construction of the Vec, which is fine).
        timeline.sort_by_key(|(at, _)| *at);

        // Drop a card's own audio playback from the events that reinforce it
        // before that same card is graded (SV-23).
        //
        // The reviewer writes a `ReviewAudio` encounter when it reads the card
        // word aloud, timestamped a few seconds BEFORE the rating — measured
        // median 4.0 s, p90 9.4 s. Sorted into the timeline it lands ahead of
        // the rating and moves the card's anchor to "just now", so the model
        // predicts near-certain recall for the very attempt that playback was
        // part of. Measured on the real log: 95 of the 97 reviews the model
        // called at ~95% confidence had their audio played seconds earlier, and
        // the user recalled 28% of them.
        //
        // This is not the label leaking — it is the model treating *being
        // prompted* as evidence of memory. The word read aloud IS the question.
        // `review_comprehension` / `review_production` encounters are already
        // skipped above for the same reason (the paired ReviewEvent carries the
        // update); `ReviewAudio` reached the same trap by a different route.
        //
        // Only the playbacks tied to a rating are dropped. A replay the user
        // asks for outside a review is real listening exposure and still
        // counts.
        {
            let mut rating_times: HashMap<&str, Vec<i64>> = HashMap::new();
            for (at, ev) in timeline.iter() {
                if let Ev::Rev(r) = ev {
                    rating_times.entry(r.lemma.as_str()).or_default().push(*at);
                }
            }
            timeline.retain(|(at, ev)| match ev {
                Ev::Enc(e, lemma)
                    if e.encounter_context == EncounterContext::ReviewAudio =>
                {
                    !rating_times.get(lemma.as_str()).is_some_and(|times| {
                        times.iter().any(|t| {
                            *t >= *at && *t - *at < PROMPT_AUDIO_WINDOW_MS
                        })
                    })
                }
                _ => true,
            });
        }

        // Bound as `deck` so the replay below reads identically whether it is
        // starting from empty or continuing an existing deck.
        let deck = self;
        let mut observations: Vec<ReviewObservation> = Vec::new();
        for (at, ev) in timeline {
            // The one lemma this event can move across the maturity line,
            // sampled before the event so the transition can be detected after.
            let touched = match &ev {
                Ev::Enc(_, lemma) => lemma.clone(),
                Ev::Rev(r) => r.lemma.clone(),
            };
            match ev {
                Ev::Enc(e, lemma) => {
                    let (upper, total) =
                        deck.surface_case.entry(lemma.clone()).or_default();
                    if e.surface
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_uppercase())
                    {
                        *upper += 1;
                    }
                    *total += 1;

                    // What the learner met in the WILD. The reviewer posts its
                    // own card audio and line replay back as encounters, with a
                    // `review:tts`/`review:clip` source that addresses no line;
                    // as the freshest encounter of the exact word under review
                    // they would head that card's rotation forever with the
                    // bare lemma and no sentence. They are still real contact,
                    // so only the prompt bookkeeping skips them — exposure,
                    // stability and `surface_case` are untouched. Scene lines
                    // are excluded for a different reason than the reviewer's
                    // own playback: they are GENERATED. A flashcard's example
                    // sentence is a quality-sensitive surface, and a model's
                    // improvisation is not the same evidence as a line the
                    // learner actually met in the wild. Revisit once the
                    // generated text has earned that trust.
                    let generated = e
                        .source
                        .as_deref()
                        .is_some_and(|s| s.starts_with("chat:"));
                    if !generated
                        && !matches!(
                            e.encounter_context,
                            EncounterContext::ReviewAudio
                                | EncounterContext::LineIncidental
                        )
                    {
                        // The timeline is sorted, so "newest first" needs no
                        // timestamp comparison — the freshest is whatever
                        // arrived last. Caps are re-applied on every event,
                        // never batched: `fold_more` replays a tail onto a
                        // restored deck, and a deferred trim would make
                        // `fold(a ++ b)` and `fold(a).fold_more(b)` disagree.
                        push_encounter(
                            deck.encountered_as
                                .entry(lemma.clone())
                                .or_default(),
                            EncounterRef {
                                surface: e.surface.clone(),
                                source: e.source.clone(),
                                at_ms: at,
                            },
                        );
                    }

                    // `scale_by_retrievability` is true only for the unaided
                    // contexts, where we are guessing whether a retrieval
                    // happened at all.
                    let (weight, full_reset, d_step, sense, scale_by_r) =
                        match e.encounter_context {
                            // SV-23: which unaided weight depends on HOW the
                            // word arrived — read on screen, heard in ambient
                            // audio, or heard again in the re-listen player.
                            // Routed on the source prefix at Level 2 so the
                            // whole existing log reclassifies without touching
                            // an immutable row.
                            EncounterContext::Bare => (
                                weights.bare_for_source(e.source.as_deref()),
                                false,
                                0.0,
                                None,
                                true,
                            ),
                            // Heard, not shown. Same shape as bare — unaided,
                            // and scaled by retrievability because we are
                            // inferring whether a retrieval happened.
                            EncounterContext::ReviewAudio => {
                                (weights.review_audio, false, 0.0, None, true)
                            }
                            EncounterContext::LineIncidental => (
                                weights.line_incidental,
                                false,
                                0.0,
                                None,
                                true,
                            ),
                            EncounterContext::Glossed => (
                                weights.glossed,
                                true,
                                0.0,
                                e.gloss.as_deref(),
                                false,
                            ),
                            EncounterContext::HoverGlossed => (
                                weights.hover_glossed,
                                true,
                                weights.hover_difficulty_step,
                                e.gloss.as_deref(),
                                false,
                            ),
                            _ => unreachable!("review contexts filtered above"),
                        };
                    // A hover the user HELD is not reinforcement at all — it
                    // is the clearest evidence in the log that recall failed,
                    // and it applies a fraction of an "Again" instead
                    // (2026-08-18).
                    //
                    // The dwell gate is what makes flipping the sign safe. A
                    // reveal with no measured dwell keeps the pre-2026-08
                    // treatment, and that covers three cases on purpose: the
                    // entire existing log (immutable, and full of accidental
                    // cursor crossings), clients too old to measure it, and
                    // reveals the user mined from — where the gesture was
                    // collection, not failure.
                    let scene_tap =
                        matches!(
                            e.encounter_context,
                            EncounterContext::HoverGlossed
                        ) && is_deliberate_reveal(e.source.as_deref());
                    if scene_tap {
                        let scene = scene_of(e.source.as_deref()).to_string();
                        if !deck.scene_lapses.insert((lemma.clone(), scene)) {
                            continue;
                        }
                    }
                    let effect = if matches!(
                        e.encounter_context,
                        EncounterContext::HoverGlossed
                    ) && (e
                        .hover_dwell_ms
                        .is_some_and(|ms| ms >= HOVER_LAPSE_MIN_DWELL_MS)
                        || is_deliberate_reveal(e.source.as_deref()))
                    {
                        ImplicitEffect::Lapse {
                            lambda: weights.hover_lapse,
                        }
                    } else {
                        ImplicitEffect::Reinforce {
                            weight,
                            full_anchor_reset: full_reset,
                            difficulty_step: d_step,
                            scale_by_retrievability: scale_by_r,
                        }
                    };
                    // Receptive input reinforces both directions of the pair
                    // (documented simplification; the depth hierarchy is
                    // unaffected). A lapse likewise applies to both: failing to
                    // recognise a word is not evidence you could produce it.
                    for dir in [Direction::Comprehension, Direction::Production]
                    {
                        let cards =
                            deck.cards.entry((lemma.clone(), dir)).or_default();
                        cards.touch(
                            sense,
                            e.gloss.as_deref(),
                            effect,
                            at,
                            weights.passive_seed_stability,
                        );
                    }
                }
                Ev::Rev(r) => {
                    deck.review_day_words.insert((
                        r.occurred_at_ms.div_euclid(DAY_MS),
                        r.lemma.clone(),
                    ));
                    let cards = deck
                        .cards
                        .entry((r.lemma.clone(), r.direction))
                        .or_default();
                    // READ BEFORE WRITE. The prediction must see only events
                    // strictly earlier than this rating; computing it after
                    // `cards.review` would leak the answer into the feature
                    // and produce a beautiful, meaningless loss curve.
                    let key = LemmaCards::review_key(&r.sense_key, &r.gloss);
                    let prior = cards.prior_state_for(&key);
                    observations.push(ReviewObservation {
                        review_id: r.id.clone(),
                        lemma: r.lemma.clone(),
                        sense_key: key,
                        direction: r.direction,
                        occurred_at_ms: at,
                        predicted_r: prior.map(|s| retrievability(&s, at)),
                        prior_reviews: prior.map(|s| s.reviews).unwrap_or(0),
                        rating: r.rating,
                        recalled: r.rating >= 2,
                        stability: prior.map(|s| s.stability),
                        elapsed_days: prior.map(|s| {
                            (at - s.anchor_ms).max(0) as f64 / DAY_MS as f64
                        }),
                    });
                    cards.review(
                        &r.sense_key,
                        &r.gloss,
                        r.rating,
                        at,
                        weights.passive_seed_stability,
                    );
                    // Cross-direction implicit reinforcement.
                    let (w, _) = match r.direction {
                        Direction::Comprehension => {
                            (weights.cross_from_comprehension, ())
                        }
                        Direction::Production => {
                            (weights.cross_from_production, ())
                        }
                    };
                    let sibling = deck
                        .cards
                        .entry((r.lemma.clone(), r.direction.sibling()))
                        .or_default();
                    // Cross-direction reinforcement from an EXPLICIT rating:
                    // the retrieval is observed, so no probability discount.
                    sibling.touch(
                        Some(&r.gloss),
                        Some(&r.gloss),
                        ImplicitEffect::Reinforce {
                            weight: w,
                            full_anchor_reset: true,
                            difficulty_step: 0.0,
                            scale_by_retrievability: false,
                        },
                        at,
                        weights.passive_seed_stability,
                    );
                }
            }
            deck.note_maturity(&touched, at);
        }
        observations
    }
}
