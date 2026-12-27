//! Wall-clock sanity for `simulate_show` at dogfooding scale (SV-30).
//!
//! Run explicitly (it is #[ignore]d — a timing probe, not an assertion suite):
//!   cargo test -p savi-core --test simulate_scale -- --ignored --nocapture
//!   cargo test -p savi-core --release --test simulate_scale -- --ignored
//!   --nocapture

use std::time::Instant;

use savi_core::review::{Deck, Direction, LemmaCards, PairState};
use savi_core::simulate::{simulate_show, EpisodeCorpus, SimParams};

const DAY_MS: i64 = 86_400_000;
const EPOCH: i64 = 1_700_000_000_000;

fn xorshift(state: &mut u64) -> u64 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    x
}

/// A deck shaped like months of real capture: `n` lemmas, both directions,
/// 1–3 senses each, stabilities spread from fresh seeds to mature.
fn big_deck(n: usize) -> Deck {
    let mut deck = Deck::default();
    let mut rng = 0x5EED_u64;
    for i in 0..n {
        let lemma = format!("palabra{i}");
        let senses = 1 + (xorshift(&mut rng) % 3) as usize;
        for dir in [Direction::Comprehension, Direction::Production] {
            let mut cards = LemmaCards::default();
            for s in 0..senses {
                let stability =
                    0.3 + (xorshift(&mut rng) % 4000) as f64 / 100.0; // 0.3–40d
                let age_days = (xorshift(&mut rng) % 90) as i64;
                cards.senses.insert(
                    format!("sense{s}"),
                    PairState {
                        stability,
                        difficulty: 3.0
                            + (xorshift(&mut rng) % 60) as f64 / 10.0,
                        anchor_ms: EPOCH - age_days * DAY_MS,
                        reviews: (xorshift(&mut rng) % 5) as u32,
                    },
                );
                cards
                    .exposure
                    .insert(format!("sense{s}"), 1 + xorshift(&mut rng) % 20);
                cards
                    .labels
                    .insert(format!("sense{s}"), format!("meaning {s}"));
            }
            deck.cards.insert((lemma.clone(), dir), cards);
        }
    }
    deck
}

/// A House-of-Flowers-sized season: 13 episodes, ~600 distinct lemmas each
/// (half already known to the deck, half new), realistic counts.
fn season(deck_lemmas: usize) -> Vec<EpisodeCorpus> {
    let mut rng = 0xC0FFEE_u64;
    (1..=13)
        .map(|ep| {
            let lemma_counts = (0..600)
                .map(|j| {
                    let known = xorshift(&mut rng) % 2 == 0;
                    let lemma = if known {
                        format!(
                            "palabra{}",
                            xorshift(&mut rng) as usize % deck_lemmas
                        )
                    } else {
                        format!("nueva{ep}_{j}")
                    };
                    (lemma, 1 + (xorshift(&mut rng) % 8) as u32)
                })
                .collect();
            EpisodeCorpus {
                episode_number: ep,
                runtime_minutes: 31.0,
                token_count: 5_000,
                speaking_ms: 1_500_000,
                lemma_counts,
            }
        })
        .collect()
}

#[test]
#[ignore = "timing probe — run with --ignored --nocapture"]
fn dogfood_scale_timing() {
    let deck = big_deck(20_000);
    let episodes = season(20_000);
    let params = SimParams {
        reviews_per_day: 158.0,
        view_minutes_per_day: 60.0,
        watch_glossed: true,
        gloss_threshold: 0.8,
        now_ms: EPOCH,
        seed: 42,
    };
    let started = Instant::now();
    let outcome = simulate_show(&deck, "es", &episodes, &params, |_| false);
    let elapsed = started.elapsed();
    println!(
        "simulate_show: {:?}  (sim_days {}, seeded {}, gained {}, known {:.3})",
        elapsed,
        outcome.sim_days,
        outcome.seeded,
        outcome.gained.len(),
        outcome.known_ratio,
    );

    // SV-48 regression guard. This deck is larger than any real one, and the
    // serving path has a HARD ceiling that is not ours to raise: Firebase
    // Hosting kills a `/v2/**` rewrite at 60s and hands the browser a 502,
    // while Cloud Run happily logs a 200 for the request nobody is listening
    // to any more. SV-45's gain ranking took this probe from 2.1s to 171s and
    // production from 3.4s to 64s, i.e. straight through that cap.
    //
    // The budget is deliberately loose — ~3× the 19s this takes after SV-48,
    // so a slow or contended machine does not fail the build, while the 9×
    // regression that caused the outage could not possibly slip through.
    // Release build only; the debug build is far slower and not what ships.
    #[cfg(not(debug_assertions))]
    assert!(
        elapsed.as_secs() < 60,
        "simulate_show took {elapsed:?} at dogfooding scale — the serving path \
         dies at 60s (Firebase Hosting rewrite cap). See SV-48."
    );

    // A debug build's timing says nothing about the 60s production ceiling —
    // debug is far slower than release and the assertion above compiles out
    // entirely under `debug_assertions`. Running `cargo test --test
    // simulate_scale -- --ignored` without `--release` looks like it covers
    // this guard and silently proves nothing: fail loudly instead of passing
    // green. Re-run with `--release` (see this file's header, or
    // `.github/workflows/test.yml`, for the real invocation).
    #[cfg(debug_assertions)]
    panic!(
        "dogfood_scale_timing ran in a DEBUG build ({elapsed:?} elapsed) — \
         this proves \
         nothing about the 60s production ceiling (see SV-48). Re-run with: \
         cargo test -p savi-core --release --test simulate_scale -- --ignored \
          --nocapture"
    );
}
