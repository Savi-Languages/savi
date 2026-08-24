//! SV-45 acceptance: words the learner gets RIGHT must still come back.
//!
//! Blackbox through the production path — `Deck::fold` + `WordValue` +
//! `assemble_session` — with no reimplementation of selection, so this cannot
//! pass while the shipped scheduler misbehaves.
//!
//! The metric is the issue's own: of words PASSED on their first review, the
//! share ever reviewed again on a LATER day. Same-session relearning is
//! excluded because it is Modification 4 re-showing a failed card minutes
//! later, not the scheduler choosing to come back.
//!
//! Production measured **6%** on 767 such words over 32 days. This harness
//! scored the pre-SV-45 rule at **5%**, which is what makes it credible.

use std::collections::{HashMap, HashSet};

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    assemble_session, retrievability, Deck, DepthWeights, Direction, ReviewEvent, SessionScoring,
    DESIRED_RETENTION, EXPLORATION_SHARE, SENSE_CAP,
};
use savi_core::wordvalue::{WordValue, DEFAULT_PRIOR_STRENGTH};

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000;

struct Rng(u64);
impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

fn enc(lemma: &str, at_ms: i64) -> TokenEncounter {
    TokenEncounter {
        id: format!("e-{lemma}-{at_ms}"),
        lang: "es".into(),
        surface: lemma.into(),
        reading: None,
        pos: None,
        source: Some("watch:sim".into()),
        encounter_context: EncounterContext::Bare,
        gloss: None,
        hover_dwell_ms: None,
        occurred_at_ms: at_ms,
        created_at_ms: at_ms,
    }
}

fn rev(lemma: &str, at_ms: i64, rating: u8) -> ReviewEvent {
    let mut r = ReviewEvent::new("es", lemma, "", Direction::Comprehension, rating);
    r.id = format!("r-{lemma}-{at_ms}");
    r.occurred_at_ms = at_ms;
    r.created_at_ms = at_ms;
    r
}

/// Where in a card's life a review landed, and how ripe the card was.
struct Timing {
    /// 1 = the card's first review, 2 = its second, ...
    index: usize,
    /// Retrievability at the instant it was shown. 0.9 is the desired-retention
    /// line, i.e. "exactly due".
    r_at_review: f64,
    /// Days since the previous review of the same card (`None` for the first).
    gap_days: Option<f64>,
}

struct Outcome {
    /// Of words passed on their first review, the share seen again on a later day.
    pass_return: f64,
    pass_n: usize,
    /// Same, for words failed on their first review.
    hard_return: f64,
    hard_n: usize,
    introduced: usize,
    timings: Vec<Timing>,
}

/// A learner who watches every day and reviews `per_day` cards, exactly the
/// posture SV-45 is about: passive encounters keep arriving, so the candidate
/// pool never empties.
fn run(days: i64, tokens_per_day: usize, per_day: usize, vocab: usize) -> Outcome {
    let harmonic: f64 = (1..=vocab).map(|r| 1.0 / r as f64).sum();
    let cdf: Vec<f64> = {
        let mut acc = 0.0;
        (1..=vocab)
            .map(|r| {
                acc += 1.0 / r as f64;
                acc / harmonic
            })
            .collect()
    };
    let draw = |u: f64| match cdf.binary_search_by(|c| c.partial_cmp(&u).unwrap()) {
        Ok(i) => i,
        Err(i) => i.min(vocab - 1),
    };

    let mut rng = Rng(0x5F45_0001);
    let mut encounters: Vec<TokenEncounter> = Vec::new();
    let mut reviews: Vec<ReviewEvent> = Vec::new();
    let mut review_days: HashMap<String, Vec<i64>> = HashMap::new();
    let mut first_rating: HashMap<String, u8> = HashMap::new();
    let mut last_review_at: HashMap<String, i64> = HashMap::new();
    let mut timings: Vec<Timing> = Vec::new();

    for day in 0..days {
        let watch_at = START + day * DAY_MS + 12 * 3_600_000;
        let review_at = START + day * DAY_MS + 20 * 3_600_000;
        for i in 0..tokens_per_day {
            let r = draw(rng.unit());
            encounters.push(enc(&format!("w{r:05}"), watch_at + i as i64 * 1000));
        }

        let deck = Deck::fold("es", &encounters, &reviews, DepthWeights::default(), |e| {
            Some(e.surface.clone())
        });
        let counts: HashMap<String, u64> = deck
            .cards
            .iter()
            .filter(|((_, d), _)| *d == Direction::Comprehension)
            .map(|((l, _), c)| (l.clone(), c.exposure.values().sum::<u64>().max(1)))
            .collect();
        let values = WordValue::from_counts("es", counts, DEFAULT_PRIOR_STRENGTH);
        let scoring = SessionScoring::new(&values, tokens_per_day as f64);
        let throughput = deck.throughput_per_day(review_at, 14, 20.0);

        let session = assemble_session(
            &deck,
            Direction::Comprehension,
            per_day,
            review_at,
            throughput,
            (day as u64).wrapping_mul(0x9E37_79B9),
            EXPLORATION_SHARE,
            &scoring,
            |_| false,
        );

        for (i, card) in session.iter().enumerate() {
            let cards = deck.cards.get(&(card.lemma.clone(), Direction::Comprehension)).unwrap();
            let (_, st) = cards.presentable_senses(SENSE_CAP)[0];
            // A perfectly calibrated learner: recalls with the probability the
            // model assigns. Every rule faces the identical learner.
            let r_now = retrievability(st, review_at);
            let rating = if rng.unit() < r_now { 3 } else { 1 };
            let index = review_days.get(&card.lemma).map(|d| d.len()).unwrap_or(0) + 1;
            timings.push(Timing {
                index,
                r_at_review: r_now,
                gap_days: last_review_at
                    .get(&card.lemma)
                    .map(|prev| (review_at - prev) as f64 / DAY_MS as f64),
            });
            last_review_at.insert(card.lemma.clone(), review_at);
            first_rating.entry(card.lemma.clone()).or_insert(rating);
            reviews.push(rev(&card.lemma, review_at + i as i64 * 20_000, rating));
            review_days.entry(card.lemma.clone()).or_default().push(day);
        }
    }

    let distinct = |d: &Vec<i64>| d.iter().collect::<HashSet<_>>().len();
    let (mut pn, mut pb, mut hn, mut hb) = (0usize, 0usize, 0usize, 0usize);
    for (lemma, d) in review_days.iter() {
        // Only words with real runway left after their first review.
        if d[0] > days - 30 {
            continue;
        }
        match first_rating.get(lemma) {
            Some(1) => {
                hn += 1;
                if distinct(d) >= 2 {
                    hb += 1;
                }
            }
            Some(_) => {
                pn += 1;
                if distinct(d) >= 2 {
                    pb += 1;
                }
            }
            None => {}
        }
    }

    Outcome {
        pass_return: 100.0 * pb as f64 / pn.max(1) as f64,
        pass_n: pn,
        hard_return: 100.0 * hb as f64 / hn.max(1) as f64,
        hard_n: hn,
        introduced: review_days.len(),
        timings,
    }
}

fn median(mut v: Vec<f64>) -> f64 {
    if v.is_empty() {
        return f64::NAN;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
}

#[test]
fn a_word_you_got_right_is_reviewed_again() {
    let o = run(90, 200, 20, 2000);
    println!(
        "SV-45 acceptance: PASS-return {:.0}% (n={}), hard-word return {:.0}% (n={}), {} words introduced",
        o.pass_return, o.pass_n, o.hard_return, o.hard_n, o.introduced
    );

    // Does the SCHEDULE match the memory curve, or do words merely come back
    // eventually? Reported by review index: an expanding gap with the card
    // still reasonably retrievable when shown is what spaced repetition looks
    // like; flat 40-day gaps at R near zero would be "returns, far too late".
    println!("\n  review #   n   median R when shown   median gap since previous");
    for idx in 1..=5usize {
        let at: Vec<f64> =
            o.timings.iter().filter(|t| t.index == idx).map(|t| t.r_at_review).collect();
        if at.is_empty() {
            continue;
        }
        let gaps: Vec<f64> =
            o.timings.iter().filter(|t| t.index == idx).filter_map(|t| t.gap_days).collect();
        let g = if gaps.is_empty() { f64::NAN } else { median(gaps) };
        println!(
            "  {:>8}  {:>4}   {:>18.3}   {:>21}",
            idx,
            at.len(),
            median(at),
            if g.is_nan() { "—".to_string() } else { format!("{g:.1} d") }
        );
    }
    println!("  (0.9 = exactly due at FSRS's desired-retention line)\n");

    assert!(o.pass_n >= 100, "too few passed words to conclude anything (n={})", o.pass_n);

    // Coming back is not enough — the schedule has to track the forgetting
    // curve. Repeat reviews should land NEAR the desired-retention line: much
    // below and the word was left to rot before being asked about, much above
    // and the scheduler is churning cards it knows perfectly well.
    //
    // First reviews are excluded deliberately. A passively-heard word seeds at
    // `passive_seed_stability` (0.02 d), so its retrievability collapses within
    // hours and NO first review can land near the line. That is a property of
    // the seed, not of selection.
    let repeats: Vec<f64> =
        o.timings.iter().filter(|t| t.index >= 2).map(|t| t.r_at_review).collect();
    assert!(repeats.len() >= 100, "too few repeat reviews to judge timing");
    let m = median(repeats);
    assert!(
        (0.70..=0.97).contains(&m),
        "repeat reviews land at median retrievability {m:.3}; the desired-retention \
         line is {DESIRED_RETENTION}. Below the band means words are left to decay \
         before being asked about, above it means the scheduler is re-showing cards \
         that were not at risk."
    );

    // Production measured 6% and the pre-SV-45 rule scores 5% here. Anything
    // near that is the bug still present. The objective reached 64% when this
    // was swept; the bar is set well below that so ordinary tuning does not
    // trip it, and well above the broken regime it exists to catch.
    assert!(
        o.pass_return >= 40.0,
        "words passed on their first review come back only {:.0}% of the time — \
         SV-45 is not fixed (the rule this replaced scored 5% here, 6% in production)",
        o.pass_return
    );

    // The paperclip guard. A bare retention objective with no word-value term
    // scored 77% here — WORSE than the rule it replaced (83%) — because
    // rescuing a hard card buys less retrievability than introducing an easy
    // one. If this regresses, the value term has stopped doing its job.
    assert!(
        o.hard_return >= 85.0,
        "words FAILED on their first review come back only {:.0}% of the time; \
         the rule this replaced managed 83%, so the scheduler is now abandoning \
         hard words to chase cheap gains",
        o.hard_return
    );
}
