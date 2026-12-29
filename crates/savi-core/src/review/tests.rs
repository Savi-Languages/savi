fn values_for(deck: &Deck) -> crate::wordvalue::WordValue {
    let counts = deck
        .cards
        .iter()
        .filter(|((_, d), _)| *d == Direction::Comprehension)
        .map(|((l, _), c)| (l.clone(), c.exposure.values().sum::<u64>().max(1)))
        .collect();
    crate::wordvalue::WordValue::from_counts(
        "es",
        counts,
        crate::wordvalue::DEFAULT_PRIOR_STRENGTH,
    )
}

#[allow(clippy::too_many_arguments)]
fn session(
    deck: &Deck,
    direction: Direction,
    size: usize,
    now_ms: i64,
    throughput: f64,
    seed: u64,
    exploration_share: f64,
    exclude: impl Fn(&str) -> bool,
) -> Vec<SessionCard> {
    let values = values_for(deck);
    assemble_session(
        deck,
        direction,
        size,
        now_ms,
        throughput,
        seed,
        exploration_share,
        &SessionScoring::new(&values, 200.0),
        exclude,
    )
}

fn standings(
    deck: &Deck,
    direction: Direction,
    now_ms: i64,
    throughput: f64,
    exclude: impl Fn(&str) -> bool,
) -> HashMap<String, WordStanding> {
    let values = values_for(deck);
    // Describes every candidate, so no due gate — same as the word list.
    word_standings(
        deck,
        direction,
        now_ms,
        throughput,
        &SessionScoring::new(&values, 200.0).including_not_due(),
        exclude,
    )
}

fn histogram(
    deck: &Deck,
    direction: Direction,
    now_ms: i64,
    throughput: f64,
    bins: usize,
    exclude: impl Fn(&str) -> bool,
) -> (usize, Vec<UrgencyBin>) {
    let values = values_for(deck);
    // Describes the whole backlog, so no due gate — same as the overview.
    urgency_histogram(
        deck,
        direction,
        now_ms,
        throughput,
        bins,
        &SessionScoring::new(&values, 200.0).including_not_due(),
        exclude,
    )
}

use super::*;

use crate::encounter::TokenEncounter;

/// Tests write times as small offsets ("day 5"), but `Deck::fold` now
/// discards instants before 2020 as corrupt — so the helpers rebase onto a
/// plausible epoch. Relative arithmetic is unchanged; only the origin
/// moves. `EPOCH` is exported for the handful of tests that compute an
/// expected `now` themselves.
const EPOCH: i64 = EARLIEST_PLAUSIBLE_MS;

fn enc(
    surface: &str,
    ctx: EncounterContext,
    gloss: Option<&str>,
    at: i64,
) -> TokenEncounter {
    let mut e = TokenEncounter::new("es", surface, None);
    e.encounter_context = ctx;
    e.gloss = gloss.map(|g| g.to_string());
    e.occurred_at_ms = EPOCH + at;
    e
}

fn rev(
    lemma: &str,
    gloss: &str,
    dir: Direction,
    rating: u8,
    at: i64,
) -> ReviewEvent {
    let mut r = ReviewEvent::new("es", lemma, gloss, dir, rating);
    r.occurred_at_ms = EPOCH + at;
    r
}

fn identity(e: &TokenEncounter) -> Option<String> {
    Some(e.surface.to_lowercase())
}

/// The ANCHORED weights, not a hand-written copy of them.
///
/// This was once a literal duplicate of the defaults, and it drifted the
/// moment they changed — every test kept asserting against `bare: 0.05`
/// while the product shipped `0.20`, so the change under test was
/// invisible to the suite. Deriving it removes the failure mode.
///
/// ANCHORED rather than `default()` since SV-23: `default()` now reads
/// `data/depth_weights.json`, which a training run may rewrite. These
/// tests assert scheduler *behaviour* (bare beats glossed above the
/// crossover, maturity pace, the issue's urgency example), and that
/// behaviour is a property of the hand-set vector. Pinning them to
/// ANCHORED means adopting a fit can never silently invalidate the
/// reasoning they encode — a fit that breaks them should be read in the
/// trainer's report, not as a red suite.
fn w() -> DepthWeights {
    DepthWeights::ANCHORED
}

// ---- FSRS base math -------------------------------------------------

fn hover_enc(
    surface: &str,
    gloss: Option<&str>,
    dwell_ms: Option<i64>,
    at: i64,
) -> TokenEncounter {
    let mut e = enc(surface, EncounterContext::HoverGlossed, gloss, at);
    e.hover_dwell_ms = dwell_ms;
    e
}

/// A deck of `n` words, each met once, `days_ago` days before `now`.
fn deck_of(n: usize, now: i64) -> Deck {
    let encs: Vec<TokenEncounter> = (0..n)
        .flat_map(|i| {
            // Two encounters so every card has real state, spaced so the
            // urgency ranking has something to order by.
            [
                enc(
                    &format!("w{i}"),
                    EncounterContext::Bare,
                    None,
                    (i as i64 % 20) * DAY_MS,
                ),
                enc(
                    &format!("w{i}"),
                    EncounterContext::Glossed,
                    Some("meaning"),
                    (i as i64 % 20) * DAY_MS + DAY_MS,
                ),
            ]
        })
        .collect();
    let _ = now;
    Deck::fold("es", &encs, &[], DepthWeights::ANCHORED, identity)
}

fn enc_from(surface: &str, source: &str, at: i64) -> TokenEncounter {
    let mut e = enc(surface, EncounterContext::Bare, None, at);
    e.source = Some(source.to_string());
    e
}

mod exploration;
mod fold;
mod hover;
mod implicit;
mod maturity;
mod observations;
mod references;
mod review_audio;
mod scheduling;
mod scoring;
mod session;
mod source_weights;
mod standings;
mod throughput;
mod watch_exposure;
mod weights;
