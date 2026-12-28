//! SV-30 show-selector simulation: given the user's current deck and a
//! season's subtitle corpus, predict what watching it (alongside the user's
//! normal review habit) would do to their vocabulary.
//!
//! Deterministic by construction — the caller supplies `now_ms` and `seed`,
//! and the only randomness is `assemble_session`'s seeded vicinity shuffle —
//! so a re-run over the same inputs is byte-identical (testable, cacheable).
//!
//! Two runs share one day loop:
//! - **combined**: daily review session + the day's watched episodes;
//! - **counterfactual**: the same review sessions only — no watching.
//!
//! The gain set is `(known(combined) − known(start)) − (known(cf) −
//! known(start))`, restricted to lemmas that appear in the corpus: lemmas the
//! show pushed over the maturity line that reviews alone would not have.
//! Review sets are selected exactly the way the real reviewer selects them
//! (urgency ranking over the FULL deck via [`assemble_session`]), sized by the
//! user's stated reviews/day; grades are not observed, so each selected card
//! gets the expected-value update ([`apply_expected_review`]). See
//! docs/learning/show-simulation.md.

use std::collections::HashSet;

use crate::review::{
    apply_expected_review, apply_glossed_exposure, apply_watch_exposure,
    assemble_session, known_lemmas, recall_probability, Deck, DepthWeights,
    Direction, ImplicitEffect, SessionScoring, DAY_MS, REVIEW_HORIZON_DAYS,
    SENSE_CAP,
};
use crate::wordvalue::{EncounterModel, WordValue, DEFAULT_PRIOR_STRENGTH};

/// One episode's processed subtitle corpus, in season order.
#[derive(Debug, Clone, PartialEq)]
pub struct EpisodeCorpus {
    pub episode_number: u32,
    /// TMDB runtime — the viewing-budget and gain-rate denominator.
    pub runtime_minutes: f64,
    /// RAW whitespace tokens (function words included) — the WPM numerator.
    pub token_count: u64,
    /// Overlap-merged cue time ([`crate::subtitle::speaking_time_ms`]).
    pub speaking_ms: i64,
    /// Analyzer-reportable lemma → occurrence count. Order is preserved into
    /// the fold, so it is part of the deterministic input.
    pub lemma_counts: Vec<(String, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimParams {
    /// Words reviewed per day (fractional rates alternate session sizes).
    pub reviews_per_day: f64,
    /// Show RUNTIME minutes watched per day.
    pub view_minutes_per_day: f64,
    /// Watch with inline glossing on (the extension's default posture).
    /// Glossing is decided PER OCCURRENCE, the way real watching decides it:
    /// recall below [`Self::gloss_threshold`] at that instant → a Glossed
    /// exposure (restudy: `glossed` weight, full anchor reset); otherwise a
    /// Bare one. Off = every exposure is bare (harder watching, weaker
    /// reinforcement of unknown words). The known-ratio METRIC is unaffected
    /// by this switch's meaning — it always measures un-glossed natural
    /// recall — but the learning dynamics it feeds differ.
    pub watch_glossed: bool,
    /// The user's `review.glossThreshold` setting (default 0.8) — the same
    /// number the extension glosses against.
    pub gloss_threshold: f64,
    /// The simulation's day-0 instant (the caller's clock — core stays
    /// wall-clock-free).
    pub now_ms: i64,
    /// Seed for the per-day session shuffles.
    pub seed: u64,
}

/// A corpus lemma the show (and not reviews alone) pushed to maturity.
#[derive(Debug, Clone, PartialEq)]
pub struct GainedLemma {
    pub lemma: String,
    /// Governing (lowest presentable) comprehension-sense stability at the
    /// end of the combined run.
    pub end_stability_days: f64,
}

/// How long BOTH runs keep reviewing (no watching) after the season's last
/// episode before the gain set is counted.
///
/// Without this, the gain metric was degenerate in the field: a brand-new
/// word seeds at ~half a day of stability and cannot reach the 21-day line
/// inside a one-or-two-week viewing window — especially since weak cards
/// rank below the backlog in urgency — so counting at the last episode
/// reported ~0 whenever reviews were on. The show's real contribution is the
/// words it feeds INTO the review pipeline; the settle period lets the
/// pipeline finish the job in both runs, and the counterfactual (which never
/// met the show's words) keeps the credit honest. A fixed horizon also keeps
/// seasons of different lengths comparable. Sixty days: comfortably longer
/// than the seed→21d review trajectory (~a week of touches spread over a few
/// weeks), and calendar-meaningful — "words this show adds within two
/// months".
pub const SETTLE_DAYS: u32 = 60;

#[derive(Debug, Clone, PartialEq)]
pub struct SimOutcome {
    /// Token-weighted expected recall over the whole season, measured at each
    /// episode's watch instant BEFORE that episode updates the deck.
    pub known_ratio: f64,
    /// Sorted by lemma. Counted AFTER the settle period.
    pub gained: Vec<GainedLemma>,
    /// The VIEWING window (runtime ÷ daily budget) — the settle days are not
    /// included; they are the metric's accounting horizon, not the plan.
    pub sim_days: u32,
    /// Corpus lemmas the show introduces: reportable words with no prior
    /// card at all (exclusions filtered). The pipeline-entry count — every
    /// one becomes reviewable through watching.
    pub seeded: u32,
    /// Raw tokens per minute of merged speaking time.
    pub words_per_minute: f64,
    pub total_runtime_minutes: f64,
    pub speaking_ms: i64,
    pub token_count: u64,
}

/// splitmix64 finalizer. Sequential day indices are one bit apart; xorshift
/// seeded with near-identical values produces correlated shuffles, so the
/// seed is avalanched first (same reason the cloud's form rotation does).
fn mix64(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// Per-day session sizes from a fractional daily rate: 12.5/day alternates
/// 12 and 13 via a carry accumulator, deterministically.
fn session_sizes(reviews_per_day: f64, days: u32) -> Vec<usize> {
    let rate = reviews_per_day.max(0.0);
    let mut acc = 0.0f64;
    let mut out = Vec::with_capacity(days as usize);
    for _ in 0..days {
        acc += rate;
        let n = acc.floor();
        out.push(n as usize);
        acc -= n;
    }
    out
}

/// Watch day per episode: viewing proceeds at `view_minutes_per_day` of
/// runtime through the season in order, and a whole episode is attributed to
/// the day its cumulative runtime finishes — so an episode longer than the
/// daily budget lands days later, and `sim_days` comes out as
/// `ceil(total_runtime / budget)`.
fn watch_days(
    episodes: &[EpisodeCorpus],
    view_minutes_per_day: f64,
) -> Vec<u32> {
    let budget = view_minutes_per_day.max(1e-9);
    let mut cumulative = 0.0f64;
    episodes
        .iter()
        .map(|e| {
            cumulative += e.runtime_minutes.max(0.0);
            ((cumulative / budget).ceil() as u32).saturating_sub(1)
        })
        .collect()
}

/// One simulated review session: assemble the top-`n` urgency words exactly
/// as the real reviewer would, then apply the expected-value review to each
/// presentable sense and the fold's cross-direction production touch.
fn simulate_review_session(
    deck: &mut Deck,
    lang: &str,
    n: usize,
    t_d: i64,
    reviews_per_day: f64,
    day_seed: u64,
    exclude_lemma: &impl Fn(&str) -> bool,
    weights: &DepthWeights,
) {
    // SV-45: the reviewer ranks by expected comprehension gained, which needs
    // per-word value. The deck stores OCCURRENCE counts, not exposure days, so
    // this is the coarser of the two inputs `WordValue` accepts — acceptable
    // here because the simulation models a scheduler rather than serving one,
    // and noted so the difference from production is not silent.
    let counts: std::collections::HashMap<String, u64> = deck
        .cards
        .iter()
        .filter(|((_, d), _)| *d == Direction::Comprehension)
        .map(|((lemma, _), cards)| {
            (lemma.clone(), cards.exposure.values().sum::<u64>())
        })
        .collect();
    let values = WordValue::from_counts(lang, counts, DEFAULT_PRIOR_STRENGTH);
    let scoring = SessionScoring {
        values: &values,
        // The corpus token rate the caller is simulating is not threaded down
        // here; the trailing default the urgency model uses is close enough
        // for a projection, and it is the same for every candidate so it
        // cannot reorder them relative to one another by much.
        tokens_per_day: reviews_per_day.max(0.1) * 100.0,
        horizon_days: REVIEW_HORIZON_DAYS,
        model: EncounterModel::default(),
        weights: *weights,
        // The simulation models a real sitting, so it inherits the session's
        // due gate.
        require_due: true,
    };
    let session = assemble_session(
        deck,
        Direction::Comprehension,
        n,
        t_d,
        reviews_per_day.max(0.1),
        day_seed,
        // No exploration: the simulation MODELS a scheduler rather than
        // instrumenting one, and its projections should reflect pure ranked
        // selection.
        0.0,
        &scoring,
        exclude_lemma,
    );
    let picks: Vec<(String, Vec<String>)> = session
        .into_iter()
        .map(|c| (c.lemma, c.senses.into_iter().map(|s| s.sense_key).collect()))
        .collect();
    for (lemma, sense_keys) in picks {
        for key in &sense_keys {
            if let Some(cards) = deck
                .cards
                .get_mut(&(lemma.clone(), Direction::Comprehension))
            {
                if let Some(state) = cards.senses.get_mut(key.as_str()) {
                    apply_expected_review(state, t_d);
                    *cards.exposure.entry(key.clone()).or_default() += 1;
                }
            }
            // An observed comprehension review implicitly reinforces the
            // production direction — the fold's Rev branch, replayed.
            let sibling = deck
                .cards
                .entry((lemma.clone(), Direction::Production))
                .or_default();
            sibling.touch(
                Some(key),
                Some(key),
                ImplicitEffect::Reinforce {
                    weight: weights.cross_from_comprehension,
                    full_anchor_reset: true,
                    difficulty_step: 0.0,
                    scale_by_retrievability: false,
                },
                t_d,
                weights.passive_seed_stability,
            );
        }
    }
}

/// Run the combined and counterfactual simulations over one season.
///
/// `exclude_lemma` is the same seam the session assembler uses (ES
/// proper-noun heuristic): excluded lemmas are never reviewed, never counted
/// in the known-% accumulator, and never reported as gains — a show can't
/// claim credit for teaching character names.
pub fn simulate_show(
    deck: &Deck,
    // SV-45: the reviewer's ranking needs the language's frequency list as the
    // prior on word value, so the simulation has to name it to keep selecting
    // the way production does.
    lang: &str,
    episodes: &[EpisodeCorpus],
    params: &SimParams,
    exclude_lemma: impl Fn(&str) -> bool,
) -> SimOutcome {
    let weights = DepthWeights::default();
    let days = watch_days(episodes, params.view_minutes_per_day);
    let sim_days = days.iter().max().map(|d| d + 1).unwrap_or(0);
    // Reviews continue through the settle period; watching stops at sim_days.
    let total_days = if episodes.is_empty() {
        0
    } else {
        sim_days + SETTLE_DAYS
    };
    let sizes = session_sizes(params.reviews_per_day, total_days);

    let start_known = known_lemmas(deck, Direction::Comprehension);
    let seeded = episodes
        .iter()
        .flat_map(|e| e.lemma_counts.iter().map(|(l, _)| l.as_str()))
        .collect::<HashSet<&str>>()
        .into_iter()
        .filter(|l| !exclude_lemma(l))
        .filter(|l| {
            !deck
                .cards
                .contains_key(&((*l).to_string(), Direction::Comprehension))
        })
        .count() as u32;
    let mut combined = deck.clone();
    let mut counterfactual = deck.clone();

    let mut num = 0.0f64;
    let mut den = 0.0f64;

    for d in 0..total_days {
        let t_d = params.now_ms + d as i64 * DAY_MS;

        // Reviews first (a session precedes the evening's viewing): same
        // sizes and seeds in both runs, so their divergence is exactly the
        // watch encounters' influence.
        let n = sizes[d as usize];
        if n > 0 {
            let day_seed = mix64(params.seed ^ u64::from(d));
            for run in [&mut combined, &mut counterfactual] {
                simulate_review_session(
                    run,
                    lang,
                    n,
                    t_d,
                    params.reviews_per_day,
                    day_seed,
                    &exclude_lemma,
                    &weights,
                );
            }
        }

        // Then the day's episodes (combined run only; none during settle).
        // Known-% is measured over the whole episode BEFORE its updates
        // apply — recall at the moment of watching, not after the credit.
        if d >= sim_days {
            continue;
        }
        for (idx, episode) in episodes.iter().enumerate() {
            if days[idx] != d {
                continue;
            }
            for (lemma, count) in &episode.lemma_counts {
                if !exclude_lemma(lemma) {
                    num += f64::from(*count)
                        * recall_probability(&combined, lemma, t_d);
                    den += f64::from(*count);
                }
            }
            for (lemma, count) in &episode.lemma_counts {
                for _ in 0..*count {
                    // Gloss per occurrence at current recall, as real watching
                    // does — a word glossed early in the episode can cross the
                    // threshold and arrive bare later.
                    if params.watch_glossed
                        && recall_probability(&combined, lemma, t_d)
                            < params.gloss_threshold
                    {
                        apply_glossed_exposure(
                            &mut combined,
                            lemma,
                            t_d,
                            &weights,
                        );
                    } else {
                        apply_watch_exposure(
                            &mut combined,
                            lemma,
                            t_d,
                            &weights,
                        );
                    }
                }
            }
        }
    }

    let corpus: HashSet<&str> = episodes
        .iter()
        .flat_map(|e| e.lemma_counts.iter().map(|(l, _)| l.as_str()))
        .collect();
    let combined_known = known_lemmas(&combined, Direction::Comprehension);
    let cf_known = known_lemmas(&counterfactual, Direction::Comprehension);
    let mut gained: Vec<GainedLemma> = corpus
        .into_iter()
        .filter(|l| !exclude_lemma(l))
        .filter(|l| {
            combined_known.contains(*l)
                && !start_known.contains(*l)
                && !cf_known.contains(*l)
        })
        .map(|l| GainedLemma {
            lemma: l.to_string(),
            end_stability_days: governing_stability(&combined, l),
        })
        .collect();
    gained.sort_by(|a, b| a.lemma.cmp(&b.lemma));

    let token_count: u64 = episodes.iter().map(|e| e.token_count).sum();
    let speaking_ms: i64 = episodes.iter().map(|e| e.speaking_ms.max(0)).sum();
    let total_runtime_minutes: f64 =
        episodes.iter().map(|e| e.runtime_minutes.max(0.0)).sum();
    let words_per_minute = if speaking_ms > 0 {
        token_count as f64 / (speaking_ms as f64 / 60_000.0)
    } else {
        0.0
    };

    SimOutcome {
        known_ratio: if den > 0.0 { num / den } else { 0.0 },
        gained,
        sim_days,
        seeded,
        words_per_minute,
        total_runtime_minutes,
        speaking_ms,
        token_count,
    }
}

/// The governing comprehension sense's stability — the lowest among the
/// presentable senses, i.e. the same sense [`known_lemmas`] gates on.
fn governing_stability(deck: &Deck, lemma: &str) -> f64 {
    deck.cards
        .get(&(lemma.to_string(), Direction::Comprehension))
        .map(|cards| {
            cards
                .presentable_senses(SENSE_CAP)
                .iter()
                .map(|(_, s)| s.stability)
                .fold(f64::INFINITY, f64::min)
        })
        .filter(|s| s.is_finite())
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::review::{LemmaCards, PairState};

    /// Any instant past review.rs's corrupt-timestamp guard.
    const EPOCH: i64 = 1_700_000_000_000;

    /// A deck where each lemma has one "meaning" sense in BOTH directions
    /// with the given stability and anchor (difficulty 5, one prior review).
    fn deck_with(entries: &[(&str, f64, i64)]) -> Deck {
        let mut deck = Deck::default();
        for (lemma, stability, anchor_ms) in entries {
            for dir in [Direction::Comprehension, Direction::Production] {
                let mut cards = LemmaCards::default();
                cards.senses.insert(
                    "meaning".to_string(),
                    PairState {
                        stability: *stability,
                        difficulty: 5.0,
                        anchor_ms: *anchor_ms,
                        reviews: 1,
                    },
                );
                cards
                    .labels
                    .insert("meaning".to_string(), "meaning".to_string());
                cards.exposure.insert("meaning".to_string(), 3);
                deck.cards.insert(((*lemma).to_string(), dir), cards);
            }
        }
        deck
    }

    fn ep(
        n: u32,
        runtime_min: f64,
        lemma_counts: &[(&str, u32)],
    ) -> EpisodeCorpus {
        EpisodeCorpus {
            episode_number: n,
            runtime_minutes: runtime_min,
            token_count: lemma_counts
                .iter()
                .map(|(_, c)| *c as u64)
                .sum::<u64>()
                * 2,
            speaking_ms: (runtime_min * 30_000.0) as i64,
            lemma_counts: lemma_counts
                .iter()
                .map(|(l, c)| ((*l).to_string(), *c))
                .collect(),
        }
    }

    fn params(reviews_per_day: f64, view_minutes_per_day: f64) -> SimParams {
        SimParams {
            reviews_per_day,
            view_minutes_per_day,
            watch_glossed: false,
            gloss_threshold: 0.8,
            now_ms: EPOCH,
            seed: 42,
        }
    }

    #[test]
    fn session_sizes_spread_fractional_rates() {
        assert_eq!(session_sizes(0.5, 4), vec![0, 1, 0, 1]);
        assert_eq!(session_sizes(12.5, 2), vec![12, 13]);
        assert_eq!(session_sizes(0.0, 3), vec![0, 0, 0]);
    }

    #[test]
    fn episodes_pack_into_days_by_runtime_budget() {
        let eps = vec![ep(1, 30.0, &[]), ep(2, 30.0, &[]), ep(3, 30.0, &[])];
        assert_eq!(watch_days(&eps, 60.0), vec![0, 0, 1]);
        // An episode longer than the daily budget finishes days later.
        let long = vec![ep(1, 60.0, &[]), ep(2, 60.0, &[])];
        assert_eq!(watch_days(&long, 30.0), vec![1, 3]);
    }

    #[test]
    fn identical_inputs_produce_identical_outcomes() {
        let deck = deck_with(&[
            ("casa", 5.0, EPOCH - 2 * DAY_MS),
            ("perro", 1.0, EPOCH - 10 * DAY_MS),
        ]);
        let eps = vec![
            ep(1, 45.0, &[("casa", 5), ("perro", 3), ("nuevo", 7)]),
            ep(2, 45.0, &[("casa", 2), ("lejos", 4)]),
        ];
        let a =
            simulate_show(&deck, "es", &eps, &params(10.0, 45.0), |_| false);
        let b =
            simulate_show(&deck, "es", &eps, &params(10.0, 45.0), |_| false);
        assert_eq!(a, b);
    }

    #[test]
    fn watch_driven_maturation_is_a_gain_when_reviews_alone_would_not_cross() {
        // S = 20d, last seen 20 days ago → r = 0.9; a single bare watch
        // exposure multiplies stability by ≈1.41, crossing the 21d line.
        // With zero reviews the counterfactual cannot cross → a show gain
        // (and the settle period, having no reviews, changes nothing).
        let deck = deck_with(&[("casi", 20.0, EPOCH - 20 * DAY_MS)]);
        let eps = vec![ep(1, 60.0, &[("casi", 1)])];
        let out =
            simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
        assert_eq!(out.gained.len(), 1, "gained: {:?}", out.gained);
        assert_eq!(out.gained[0].lemma, "casi");
        assert!(out.gained[0].end_stability_days >= 21.0);
        assert_eq!(out.seeded, 0, "casi was already in the deck");
    }

    #[test]
    fn settle_reviews_mature_the_words_the_show_seeds() {
        // The degenerate case found in the field: a NEW word cannot reach the
        // 21-day line inside a short viewing window, so counting at the last
        // episode reported 0 gains whenever reviews were on. The settle
        // period fixes it: watching seeds the word, the following weeks'
        // reviews mature it in the combined run, and the counterfactual never
        // met it at all → a real, attributable gain.
        let eps = vec![ep(1, 45.0, &[("oscuridad", 3)])];
        let out = simulate_show(
            &Deck::default(),
            "es",
            &eps,
            &params(5.0, 60.0),
            |_| false,
        );
        assert_eq!(out.sim_days, 1, "the viewing window itself is one day");
        assert_eq!(out.seeded, 1);
        assert_eq!(out.gained.len(), 1, "gained: {:?}", out.gained);
        assert_eq!(out.gained[0].lemma, "oscuridad");
        assert!(out.gained[0].end_stability_days >= 21.0);
    }

    #[test]
    fn seeded_counts_only_never_met_corpus_lemmas() {
        let deck = deck_with(&[("casa", 5.0, EPOCH - 2 * DAY_MS)]);
        let eps = vec![ep(1, 45.0, &[("casa", 2), ("nuevo", 1), ("lejos", 1)])];
        let out =
            simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
        assert_eq!(
            out.seeded, 2,
            "casa was already met; nuevo and lejos are new"
        );
    }

    #[test]
    fn excluded_lemmas_do_not_count_as_seeded() {
        let eps = vec![ep(1, 45.0, &[("müller", 4)])];
        let out = simulate_show(
            &Deck::default(),
            "es",
            &eps,
            &params(0.0, 60.0),
            |l| l == "müller",
        );
        assert_eq!(out.seeded, 0);
    }

    #[test]
    fn review_only_maturation_is_subtracted_by_the_counterfactual() {
        // Same word, but with reviews available the counterfactual reviews it
        // too (it is the only candidate) and crosses on its own → NOT a gain
        // attributable to the show.
        let deck = deck_with(&[("casi", 20.0, EPOCH - 20 * DAY_MS)]);
        let eps = vec![ep(1, 60.0, &[("casi", 1)])];
        let out =
            simulate_show(&deck, "es", &eps, &params(5.0, 60.0), |_| false);
        assert!(out.gained.is_empty(), "gained: {:?}", out.gained);
    }

    #[test]
    fn known_ratio_is_measured_before_the_episodes_updates() {
        // A corpus of one never-met lemma: recall is 0 at watch time even
        // though watching then seeds and strengthens it.
        let eps = vec![ep(1, 30.0, &[("nuevo", 10)])];
        let out = simulate_show(
            &Deck::default(),
            "es",
            &eps,
            &params(0.0, 60.0),
            |_| false,
        );
        assert_eq!(out.known_ratio, 0.0);
    }

    #[test]
    fn known_ratio_reflects_current_recall_of_met_words() {
        let deck = deck_with(&[("casa", 100.0, EPOCH - DAY_MS)]);
        let eps = vec![ep(1, 30.0, &[("casa", 10)])];
        let out =
            simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
        assert!(out.known_ratio > 0.95, "got {}", out.known_ratio);
    }

    #[test]
    fn excluded_lemmas_never_gain_or_count_toward_known_ratio() {
        // Watch-gainable (same shape as the gain test) but excluded — a
        // proper noun must not appear as a vocabulary gain or drag known-%.
        let deck = deck_with(&[("müller", 20.0, EPOCH - 20 * DAY_MS)]);
        let eps = vec![ep(1, 60.0, &[("müller", 1)])];
        let out = simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |l| {
            l == "müller"
        });
        assert!(out.gained.is_empty());
        assert_eq!(
            out.known_ratio, 0.0,
            "excluded tokens leave the accumulator empty"
        );
    }

    #[test]
    fn outcome_totals_and_wpm() {
        let mut e1 = ep(1, 20.0, &[("casa", 1)]);
        e1.token_count = 300;
        e1.speaking_ms = 120_000;
        let mut e2 = ep(2, 25.0, &[("casa", 1)]);
        e2.token_count = 200;
        e2.speaking_ms = 80_000;
        let out = simulate_show(
            &Deck::default(),
            "es",
            &[e1, e2],
            &params(0.0, 60.0),
            |_| false,
        );
        assert_eq!(out.token_count, 500);
        assert_eq!(out.speaking_ms, 200_000);
        // 500 tokens over 200s of speech = 150 words/min.
        assert!(
            (out.words_per_minute - 150.0).abs() < 1e-9,
            "got {}",
            out.words_per_minute
        );
        assert!((out.total_runtime_minutes - 45.0).abs() < 1e-9);
        assert_eq!(out.sim_days, 1);
    }

    #[test]
    fn empty_corpus_yields_a_zeroed_outcome() {
        let out = simulate_show(
            &Deck::default(),
            "es",
            &[],
            &params(10.0, 60.0),
            |_| false,
        );
        assert_eq!(out.sim_days, 0);
        assert_eq!(out.known_ratio, 0.0);
        assert!(out.gained.is_empty());
        assert_eq!(out.words_per_minute, 0.0);
        assert_eq!(out.seeded, 0);
    }

    #[test]
    fn glossed_watching_restudies_weak_words_and_lifts_later_recall() {
        // "raro" at S = 2d, last seen 20 days ago → r ≈ 0.55, well below the
        // 0.8 gloss threshold, so with glossing on its exposure is GLOSSED
        // (full anchor reset) rather than bare (partial move). By episode 2
        // the next day, the glossed run recalls it near-perfectly while the
        // bare run's anchor still sits days back — so the season-wide
        // known-ratio must come out strictly higher with glossing on.
        let deck = deck_with(&[("raro", 2.0, EPOCH - 20 * DAY_MS)]);
        let eps =
            vec![ep(1, 30.0, &[("raro", 1)]), ep(2, 30.0, &[("raro", 1)])];
        let mut glossed_params = params(0.0, 30.0);
        glossed_params.watch_glossed = true;
        let glossed =
            simulate_show(&deck, "es", &eps, &glossed_params, |_| false);
        let bare =
            simulate_show(&deck, "es", &eps, &params(0.0, 30.0), |_| false);
        assert!(
            glossed.known_ratio > bare.known_ratio,
            "glossed {} vs bare {}",
            glossed.known_ratio,
            bare.known_ratio
        );
    }

    #[test]
    fn well_known_words_are_never_glossed() {
        // r(20d at S=20) = 0.9 ≥ the 0.8 threshold: glossing never fires, so
        // a glossed-mode run is bit-identical to a bare run.
        let deck = deck_with(&[("casi", 20.0, EPOCH - 20 * DAY_MS)]);
        let eps = vec![ep(1, 60.0, &[("casi", 1)])];
        let mut glossed_params = params(0.0, 60.0);
        glossed_params.watch_glossed = true;
        let glossed =
            simulate_show(&deck, "es", &eps, &glossed_params, |_| false);
        let bare =
            simulate_show(&deck, "es", &eps, &params(0.0, 60.0), |_| false);
        assert_eq!(glossed, bare);
    }
}
