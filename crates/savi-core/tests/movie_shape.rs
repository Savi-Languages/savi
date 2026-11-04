//! SV-48: a film is a one-element `episodes` slice. The spec claims nothing in
//! `simulate_show` is TV-shaped; this is that claim, executed.
//!
//! If this test fails, the design doc's central "savi-core needs no change"
//! assumption is wrong and the media-simulation plan needs re-planning — do
//! NOT edit `crates/savi-core/src` to make it pass.

use savi_core::review::{Deck, Direction, LemmaCards, PairState};
use savi_core::simulate::{simulate_show, EpisodeCorpus, SimParams};

const DAY_MS: i64 = 86_400_000;
/// Any instant past review.rs's corrupt-timestamp guard (same value used by
/// simulate.rs's own unit tests and simulate_scale.rs).
const EPOCH: i64 = 1_700_000_000_000;

fn xorshift(state: &mut u64) -> u64 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    x
}

/// Real Spanish lemmas that are also on the "es" frequency list as surface
/// forms (`frequency::rank` looks the lemma string up directly), so
/// `WordValue`'s Zipf prior actually engages instead of treating every
/// candidate as off-list. Ranks span common ("casa", #91) to modest
/// ("silla", #1579) — verified against `data/frequency-es.txt`.
const SPANISH_LEMMAS: &[&str] = &[
    "casa", "perro", "agua", "tiempo", "hombre", "mujer", "trabajo", "ciudad",
    "libro", "amigo", "comida", "noche", "dinero", "coche", "escuela",
    "puerta", "mesa", "silla", "ventana", "calle",
];

/// A deck shaped like `simulate_scale::big_deck` — both directions, 1–3
/// senses each, stabilities spread from fresh seeds to mature — but a couple
/// dozen real lemmas instead of tens of thousands of synthetic ones, so this
/// test stays fast enough for the default `cargo test -p savi-core` loop.
///
/// Only the first half of `SPANISH_LEMMAS` are seeded here; the rest are left
/// absent from the deck so the film also introduces brand-new words, the same
/// half-known/half-new shape `simulate_scale::season` uses for TV episodes.
fn small_deck() -> Deck {
    let mut deck = Deck::default();
    let mut rng = 0x5EED_u64;
    for lemma in &SPANISH_LEMMAS[..SPANISH_LEMMAS.len() / 2] {
        let senses = 1 + (xorshift(&mut rng) % 3) as usize;
        for dir in [Direction::Comprehension, Direction::Production] {
            let mut cards = LemmaCards::default();
            for s in 0..senses {
                let stability =
                    0.3 + (xorshift(&mut rng) % 4000) as f64 / 100.0; // 0.3-40d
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
            deck.cards.insert(((*lemma).to_string(), dir), cards);
        }
    }
    deck
}

/// One film's lemma occurrences: all of `SPANISH_LEMMAS` (half already in
/// `small_deck`, half brand-new to the learner), with varied counts — the
/// per-episode `lemma_counts` shape `simulate_scale::season` uses, just for
/// a single film instead of 13 episodes.
fn spanish_counts() -> Vec<(String, u32)> {
    let mut rng = 0xC0FFEE_u64;
    SPANISH_LEMMAS
        .iter()
        .map(|lemma| {
            ((*lemma).to_string(), 1 + (xorshift(&mut rng) % 40) as u32)
        })
        .collect()
}

#[test]
fn a_single_long_episode_spreads_over_days_and_reports_per_minute_metrics() {
    let deck = small_deck();
    let film = vec![EpisodeCorpus {
        episode_number: 1,
        runtime_minutes: 118.0,
        token_count: 9_000,
        speaking_ms: 4_000_000,
        lemma_counts: spanish_counts(),
    }];
    let params = SimParams {
        reviews_per_day: 20.0,
        view_minutes_per_day: 60.0, // 118 min at 60/day = 2 days of watching
        watch_glossed: true,
        gloss_threshold: 0.8,
        now_ms: EPOCH,
        seed: 7,
    };
    let out = simulate_show(&deck, "es", &film, &params, |_| false);

    // sim_days is `max(watch_days) + 1`. watch_days for a single 118-minute
    // episode at a 60 min/day budget: ceil(118/60) - 1 = 1, so sim_days = 2 —
    // NOT because the film's runtime is spread across two simulated days.
    // `watch_days` attributes a WHOLE episode to the single day its
    // cumulative runtime finishes (see simulate.rs's doc comment on that
    // function), so all 118 minutes land on day 1 alone; day 0 is a review-only
    // day with no watching at all. That is correct for a film (watched in one
    // sitting) and is exactly what distinguishes it from a season, where
    // per-episode runtimes are individually shorter than the daily budget and
    // so land on different days. A later reader should not "fix" this as if
    // the film's runtime were incorrectly split.
    assert_eq!(
        out.sim_days, 2,
        "a 118-minute film at 60 min/day spans two days"
    );
    assert!(out.total_runtime_minutes == 118.0);
    // Deterministic from the fixture: 9,000 tokens over 4,000,000ms speaking
    // (66.667 min) of merged cue time = 135.0 wpm exactly — a units
    // regression (e.g. dividing by runtime_minutes instead of speaking
    // minutes, or forgetting the ms→min conversion) would still be `> 0.0`.
    assert!(
        (out.words_per_minute - 135.0).abs() < 1e-9,
        "got {}",
        out.words_per_minute
    );
    assert!(out.known_ratio > 0.0 && out.known_ratio <= 1.0);
}
