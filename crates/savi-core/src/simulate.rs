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

mod calendar;
mod reviews;

use calendar::{session_sizes, watch_days};
use reviews::{governing_stability, simulate_review_session};

use std::collections::HashSet;

use crate::review::{
    apply_glossed_exposure, apply_watch_exposure, known_lemmas,
    recall_probability, Deck, DepthWeights, Direction, DAY_MS,
};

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

#[cfg(test)]
mod tests;
