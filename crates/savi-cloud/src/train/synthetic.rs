//! SV-23's most important test: can the fitter recover a weight vector from
//! data that vector generated?
//!
//! This is the self-test the whole exercise rests on. We build an event log
//! under a KNOWN θ\*, sample each review outcome from the model's own predicted
//! recall probability, and then hand the fitter the log without telling it θ\*.
//! If it cannot find θ\* in data θ\* produced — where the model is, by
//! construction, exactly correct — then nothing it reports about real data is
//! worth reading. A leaky forward pass, a sign error in the loss, a mis-mapped
//! parameter index: all of them show up here and almost nowhere else.

use std::collections::HashSet;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    Deck, DepthWeights, Direction, ReviewEvent, DEPTH_WEIGHT_COUNT,
    EARLIEST_PLAUSIBLE_MS,
};

use super::dataset::Dataset;
use super::loss;
use super::select::{self, SearchBudget, CHI2_1DF_BONFERRONI};

const DAY: i64 = 86_400_000;

/// Build a log of `n_words` words, each with a run of passive encounters
/// followed by a review, with outcomes sampled from the truth-model's own R.
///
/// The encounter pattern deliberately varies per word (different mixes of
/// read / heard / glossed, different gaps), because a weight is only
/// identifiable if the data contains *contrast* — if every word had the same
/// history, every θ that produced the same average R would fit equally well.
fn generate(
    truth: DepthWeights,
    n_words: usize,
    seed: u64,
) -> (Vec<TokenEncounter>, Vec<ReviewEvent>) {
    generate_with(truth, n_words, seed, false)
}

/// As [`generate`], optionally emitting SV-10 scene encounters.
///
/// Opt-in rather than always-on. The passive mix here is calibrated — the
/// recovery tests depend on `bare_read` and `glossed` being identifiable from
/// it — and folding four more encounter kinds into every word dilutes that
/// signal enough to break them. Adding data to prove an unrelated point is not
/// worth detuning a fixture that took measurement to get right.
fn generate_with(
    truth: DepthWeights,
    n_words: usize,
    seed: u64,
    chat: bool,
) -> (Vec<TokenEncounter>, Vec<ReviewEvent>) {
    let mut rng = StdRng::seed_from_u64(seed);
    let mut encounters = Vec::new();
    let mut reviews = Vec::new();

    for w in 0..n_words {
        let lemma = format!("w{w}");
        let start = EARLIEST_PLAUSIBLE_MS + (w as i64 % 30) * DAY;

        // Generated one word at a time, into per-word buffers. Deck state is
        // keyed by (lemma, direction) and cross-direction reinforcement stays
        // inside one lemma, so folding this word's own events yields exactly
        // the R a full-log fold would — at a fraction of the cost. Building
        // the whole log first and re-folding it per review is quadratic, and
        // turned this file into a four-minute test run.
        let mut word_encs: Vec<TokenEncounter> = Vec::new();
        let mut word_revs: Vec<ReviewEvent> = Vec::new();

        // A varied passive history: 0–6 reads, 0–6 hearings, 0–4 glosses.
        let n_read = rng.gen_range(0..7);
        let n_heard = rng.gen_range(0..7);
        let n_gloss = rng.gen_range(0..5);
        let mut t = start;
        let mut push = |ctx: EncounterContext,
                        source: &str,
                        gloss: Option<&str>,
                        at: i64| {
            let mut e = TokenEncounter::new("xx", &lemma, None);
            e.encounter_context = ctx;
            e.source = Some(source.to_string());
            e.gloss = gloss.map(|g| g.to_string());
            e.occurred_at_ms = at;
            word_encs.push(e);
        };
        for _ in 0..n_read {
            t += rng.gen_range(1..6) * DAY / 2;
            push(EncounterContext::Bare, "watch:ep1:line:1", None, t);
        }
        for _ in 0..n_heard {
            t += rng.gen_range(1..6) * DAY / 2;
            push(EncounterContext::Bare, "ambient:Podcast", None, t);
        }
        for _ in 0..n_gloss {
            t += rng.gen_range(1..6) * DAY / 2;
            push(
                EncounterContext::Glossed,
                "watch:ep1:line:2",
                Some("meaning"),
                t,
            );
        }

        // Scene practice (SV-10), when asked for. The generator is what
        // decides which parameters the fitter can even see, so a weight with
        // no synthetic support would stay pinned forever and nobody would
        // notice the plumbing was never wired. Real logs carry none of these
        // yet; this is how the path is proven before they do.
        for _ in 0..(if chat { rng.gen_range(0..4) } else { 0 }) {
            t += rng.gen_range(1..6) * DAY / 2;
            push(EncounterContext::Bare, "chat:read:s1", None, t);
        }
        for _ in 0..(if chat { rng.gen_range(0..4) } else { 0 }) {
            t += rng.gen_range(1..6) * DAY / 2;
            push(EncounterContext::Bare, "chat:heard:s1", None, t);
        }
        for _ in 0..(if chat { rng.gen_range(0..3) } else { 0 }) {
            t += rng.gen_range(1..6) * DAY / 2;
            push(EncounterContext::Bare, "chat:spoken:s1", None, t);
        }
        for _ in 0..(if chat { rng.gen_range(0..3) } else { 0 }) {
            t += rng.gen_range(1..6) * DAY / 2;
            push(EncounterContext::Bare, "chat:echo:s1", None, t);
        }

        // One or two reviews, spaced well past the session gap.
        let n_rev = if rng.gen_bool(0.35) { 2 } else { 1 };
        for _ in 0..n_rev {
            t += rng.gen_range(2..25) * DAY;
            let mut probe = ReviewEvent::new(
                "xx",
                &lemma,
                "meaning",
                Direction::Comprehension,
                3,
            );
            probe.occurred_at_ms = t;

            // Replay the log INCLUDING this review under the TRUTH weights and
            // read off the R the model predicted for it — then flip a coin
            // weighted by that R. This is what makes the synthetic data honest:
            // outcomes are generated by exactly the process the fitter assumes,
            // so the truth vector really is the maximum-likelihood answer.
            word_revs.push(probe.clone());
            let predicted = Deck::fold_with_observations(
                "xx",
                &word_encs,
                &word_revs,
                truth,
                |e: &TokenEncounter| Some(e.surface.clone()),
            )
            .1
            .into_iter()
            .find(|o| o.review_id == probe.id)
            .and_then(|o| o.predicted_r);

            word_revs.pop();
            let Some(r) = predicted else { continue };
            probe.rating = if rng.gen_bool(r.clamp(0.001, 0.999)) {
                3
            } else {
                1
            };
            word_revs.push(probe);
        }
        encounters.append(&mut word_encs);
        reviews.append(&mut word_revs);
    }
    (encounters, reviews)
}

fn dataset_from(
    encounters: Vec<TokenEncounter>,
    reviews: Vec<ReviewEvent>,
) -> Dataset {
    // No analyzer: the synthetic surfaces ARE lemmas, so identity mapping.
    struct Identity;
    impl savi_core::analyzer::Analyzer for Identity {
        fn lang(&self) -> &'static str {
            "xx"
        }
        fn analyze(
            &self,
            text: &str,
        ) -> Vec<savi_core::analyzer::AnalyzedToken> {
            vec![savi_core::analyzer::AnalyzedToken {
                surface: text.to_string(),
                lemma: text.to_string(),
                // "content" is the universal tag for analyzers with no real
                // POS tagger — it makes the token reportable.
                pos: "content".into(),
                pos_sub: String::new(),
                reading: None,
            }]
        }
    }
    Dataset::prepare("xx", encounters, reviews, Some(&Identity))
}

#[test]
fn the_fitter_recovers_weights_from_data_those_weights_generated() {
    // Truth sits far from ANCHORED in the two well-supported directions, so
    // recovery cannot be confused with "the optimizer never moved".
    let mut truth = DepthWeights::ANCHORED;
    truth.bare_read = 0.55;
    truth.glossed = 0.02;

    let (encs, revs) = generate(truth, 700, 20_260_723);
    let ds = dataset_from(encs, revs);
    assert!(
        ds.examples().len() > 300,
        "generated {} examples",
        ds.examples().len()
    );

    // Fit ONLY the two parameters the generator actually varied. Selection is
    // tested separately; this test is about whether the optimizer can find a
    // known optimum.
    let free = [0usize, 4]; // bareRead, glossed
    let mut objective = |w: DepthWeights| {
        loss::evaluate(&ds.predictions(w, None)).log_likelihood
    };
    let (fitted, ll, _) = select::fit_subset(
        &mut objective,
        DepthWeights::ANCHORED,
        &free,
        SearchBudget {
            random_samples: 150,
            starts: 3,
            max_evals_per_start: 500,
            ..Default::default()
        },
    );

    let truth_ll = objective(truth);
    let anchored_ll = objective(DepthWeights::ANCHORED);
    assert!(
        ll >= truth_ll - 3.0,
        "fit ({ll:.2}) should reach the truth's likelihood ({truth_ll:.2})"
    );
    assert!(
        ll > anchored_ll,
        "fit ({ll:.2}) must beat anchored ({anchored_ll:.2})"
    );

    // Recovery tolerance is generous on purpose: with ~900 Bernoulli draws the
    // likelihood surface has a real width, and the sampling noise in θ̂ is a
    // property of the data, not a defect in the optimizer.
    assert!(
        (fitted.bare_read - truth.bare_read).abs() < 0.15,
        "bare_read: fitted {:.3} vs truth {:.3}",
        fitted.bare_read,
        truth.bare_read
    );
    assert!(
        (fitted.glossed - truth.glossed).abs() < 0.10,
        "glossed: fitted {:.3} vs truth {:.3}",
        fitted.glossed,
        truth.glossed
    );
}

#[test]
fn selection_frees_the_parameters_the_generator_actually_used() {
    // The generator emits no hover, no line-incidental, no re-listen, no
    // review-audio and no scene encounters, and never rates the production
    // direction. Those weights have zero supporting evidence and MUST stay
    // pinned — a fitter that "improves" a parameter it cannot see is fitting
    // noise.
    let mut truth = DepthWeights::ANCHORED;
    truth.bare_read = 0.60;
    truth.glossed = 0.01;

    let (encs, revs) = generate(truth, 900, 424_242);
    let ds = dataset_from(encs, revs);
    let support = ds.support();
    let sel = select::forward_select(
        |w| loss::evaluate(&ds.predictions(w, None)).log_likelihood,
        &support,
        SearchBudget {
            random_samples: 60,
            starts: 2,
            max_evals_per_start: 220,
            ..Default::default()
        },
        CHI2_1DF_BONFERRONI,
    );

    for name in [
        "hoverGlossed",
        "hoverLapse",
        "lineIncidental",
        "bareRelisten",
        "reviewAudio",
        "hoverDifficultyStep",
        // SV-10: no scene has ever been played, so these have no evidence
        // either. Listed explicitly so the day a real log carries chat
        // sources, this test is what notices.
        "chatRead",
        "chatHeard",
        "chatSpoken",
        "chatEcho",
    ] {
        let v = sel.verdicts.iter().find(|v| v.name == name).unwrap();
        assert!(
            !v.freed,
            "{name} has no supporting data and must stay pinned"
        );
        assert_eq!(v.fitted, v.anchored, "{name} must keep its anchored value");
    }
    let anchored = DepthWeights::ANCHORED;
    assert!(
        sel.weights.bare_read != anchored.bare_read
            || sel.weights.glossed != anchored.glossed,
        "at least one supported parameter should have moved"
    );
}

#[test]
fn a_log_the_anchored_model_already_explains_frees_nothing() {
    // The true null. Outcomes are sampled from the ANCHORED model's own
    // predictions, so the anchored vector IS the correct answer and every
    // apparent improvement is sampling noise. Nothing may be freed.
    //
    // Note this test originally used plain 50/50 coin flips, which is NOT a
    // null: `passiveSeedStability` behaves like an intercept, shifting every
    // prediction at once, so it can legitimately fit a base-rate mismatch. The
    // LRT freed it and was right to. Generating from the model itself removes
    // the mismatch and tests what was actually intended.
    let (encs, revs) = generate(DepthWeights::ANCHORED, 700, 7);
    let ds = dataset_from(encs, revs);
    assert!(
        ds.examples().len() > 300,
        "generated {} examples",
        ds.examples().len()
    );

    let sel = select::forward_select(
        |w| loss::evaluate(&ds.predictions(w, None)).log_likelihood,
        &ds.support(),
        SearchBudget {
            random_samples: 50,
            starts: 2,
            max_evals_per_start: 150,
            ..Default::default()
        },
        CHI2_1DF_BONFERRONI,
    );
    assert_eq!(
        sel.weights,
        DepthWeights::ANCHORED,
        "freed {:?}",
        sel.freed()
    );
}

// ---- invariants the fit depends on -------------------------------------

#[test]
fn the_kept_example_set_does_not_depend_on_the_weights() {
    // If exclusions shifted with θ, the optimizer could lower its loss by
    // quietly discarding the observations it fits worst — comparing different
    // datasets and calling it progress.
    let (encs, revs) = generate(DepthWeights::ANCHORED, 400, 31);
    let ds = dataset_from(encs, revs);

    let ids_under = |w: DepthWeights| -> HashSet<String> {
        ds.observe(w)
            .into_iter()
            .filter(|o| o.predicted_r.is_some())
            .map(|o| o.review_id)
            .collect()
    };

    let mut extreme = DepthWeights::ANCHORED;
    extreme.bare_read = 0.99;
    extreme.glossed = 0.0;
    extreme.bare_heard = 0.0;
    assert_eq!(ids_under(DepthWeights::ANCHORED), ids_under(extreme));
    assert!(!ids_under(extreme).is_empty());
}

#[test]
fn restricting_the_replay_to_reviewed_lemmas_is_lossless() {
    // `Dataset::prepare` drops encounters whose lemma is never reviewed, which
    // is a large speedup and would be a silent correctness bug if deck state
    // were shared across lemmas. Verified against the unrestricted log.
    let (mut encs, revs) = generate(DepthWeights::ANCHORED, 250, 99);
    // Add noise words that are never reviewed.
    for i in 0..400 {
        let mut e = TokenEncounter::new("xx", &format!("noise{i}"), None);
        e.encounter_context = EncounterContext::Bare;
        e.source = Some("watch:ep:line".into());
        e.occurred_at_ms = EARLIEST_PLAUSIBLE_MS + (i as i64 % 40) * DAY;
        encs.push(e);
    }

    let restricted = dataset_from(encs.clone(), revs.clone());
    assert!(restricted.encounters_dropped_unreviewed >= 400);

    let full = Deck::fold_with_observations(
        "xx",
        &encs,
        &revs,
        DepthWeights::ANCHORED,
        |e: &TokenEncounter| Some(e.surface.clone()),
    )
    .1;
    let restricted_obs = restricted.observe(DepthWeights::ANCHORED);

    assert_eq!(full.len(), restricted_obs.len());
    for (a, b) in full.iter().zip(restricted_obs.iter()) {
        assert_eq!(a.review_id, b.review_id);
        assert_eq!(
            a.predicted_r, b.predicted_r,
            "prediction changed for {}",
            a.review_id
        );
    }
}

#[test]
fn every_weight_index_maps_to_the_field_it_names() {
    // A transposed index would fit `glossed` while reporting `bareHeard`, and
    // every other test here would still pass.
    for i in 0..DEPTH_WEIGHT_COUNT {
        let mut arr = DepthWeights::ANCHORED.to_array();
        arr[i] = 0.777;
        let w = DepthWeights::from_array(arr);
        let json = serde_json::to_value(w).unwrap();
        let name = DepthWeights::NAMES[i];
        assert_eq!(
            json.get(name).and_then(|v| v.as_f64()),
            Some(0.777),
            "index {i} should be {name}"
        );
    }
}

#[test]
fn scene_encounters_make_the_chat_weights_identifiable() {
    // The four SV-10 weights are pinned today because no log contains a scene.
    // That is correct, and indistinguishable from the failure where the source
    // routing was never wired up and the fitter could not see them either.
    // Feeding the generator scene encounters separates the two.
    // Reviews included on purpose: `support` counts encounters that PRECEDE a
    // rated review, because that is the only place the fit gets a signal.
    let (encs, revs) = generate_with(DepthWeights::ANCHORED, 300, 5150, true);
    let ds = dataset_from(encs.clone(), revs);
    let support = ds.support();

    for name in ["chatRead", "chatHeard", "chatSpoken", "chatEcho"] {
        assert!(
            support.get(name).copied().unwrap_or(0) > 0,
            "{name} has no support from a log full of scene encounters"
        );
    }

    // And the routing actually distinguishes them: every modality is present.
    for modality in ["chat:read:", "chat:heard:", "chat:spoken:", "chat:echo:"]
    {
        assert!(
            encs.iter().any(|e| e
                .source
                .as_deref()
                .is_some_and(|s| s.starts_with(modality))),
            "generator emitted no {modality} encounters"
        );
    }
}

#[test]
fn chat_routing_matches_the_fold() {
    // Two copies of one routing rule: `DepthWeights::bare_for_source` decides
    // the WEIGHT, `dataset::weight_name_for` decides which weight gets the
    // SUPPORT. They must agree, or a parameter is fitted from data attributed
    // to a different one. Pinned by construction: give each weight a unique
    // value, then check the name the trainer picks resolves back to it.
    use savi_core::encounter::TokenEncounter;

    let mut w = DepthWeights::ANCHORED;
    w.bare_read = 0.01;
    w.bare_heard = 0.02;
    w.bare_relisten = 0.03;
    w.chat_read = 0.04;
    w.chat_heard = 0.05;
    w.chat_spoken = 0.06;
    w.chat_echo = 0.07;

    let by_name = |name: &str| -> f64 {
        let i = DepthWeights::NAMES.iter().position(|n| *n == name).unwrap();
        w.to_array()[i]
    };

    for source in [
        "watch:ep1:line:1",
        "ambient:Podcast",
        "episode:Show/Ep1:line:3",
        "chat:read:s1",
        "chat:heard:s1",
        "chat:spoken:s1",
        "chat:echo:s1",
        "chat:bogus:s1",
    ] {
        let e = TokenEncounter::new("xx", "w", Some(source.to_string()));
        let name = crate::train::dataset::weight_name_for_test(&e);
        assert_eq!(
            by_name(name),
            w.bare_for_source(Some(source)),
            "{source}: trainer credits {name}, but the fold uses a different \
                 weight"
        );
    }
}
