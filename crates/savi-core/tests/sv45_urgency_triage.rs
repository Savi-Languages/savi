//! SV-45 triage: does urgency ranking starve words of repeat reviews?
//!
//! Blackbox: builds decks only through the public fold + assemble_session
//! seam, exactly as the cloud serves a session.

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    assemble_session, retrievability, Deck, DepthWeights, Direction, ReviewEvent,
    EXPLORATION_SHARE,
};

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000; // mid-2025, comfortably "plausible"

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

fn enc(lemma: &str, at_ms: i64, source: &str) -> TokenEncounter {
    TokenEncounter {
        id: format!("e-{lemma}-{at_ms}-{source}"),
        lang: "es".into(),
        surface: lemma.into(),
        reading: None,
        pos: None,
        source: Some(source.into()),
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

fn build(encounters: &[TokenEncounter], reviews: &[ReviewEvent]) -> Deck {
    build_w(encounters, reviews, DepthWeights::default())
}

fn build_w(encounters: &[TokenEncounter], reviews: &[ReviewEvent], w: DepthWeights) -> Deck {
    Deck::fold("es", encounters, reviews, w, |e| Some(e.surface.clone()))
}

/// Zipf-ish vocabulary: rank r drawn with probability proportional to 1/r.
fn zipf_cdf(n: usize) -> Vec<f64> {
    let mut cdf = Vec::with_capacity(n);
    let mut acc = 0.0;
    for r in 1..=n {
        acc += 1.0 / r as f64;
        cdf.push(acc);
    }
    let total = acc;
    for c in cdf.iter_mut() {
        *c /= total;
    }
    cdf
}

fn draw(cdf: &[f64], u: f64) -> usize {
    match cdf.binary_search_by(|c| c.partial_cmp(&u).unwrap()) {
        Ok(i) => i,
        Err(i) => i.min(cdf.len() - 1),
    }
}

struct SimOut {
    review_days: std::collections::HashMap<String, Vec<i64>>,
    backlog_trace: Vec<usize>,
    t_alt_days_trace: Vec<f64>,
    distinct_seen: usize,
    /// per day: (slots filled, slots that went to a never-before-reviewed card)
    first_timer_trace: Vec<(usize, usize)>,
    /// lemma -> the rating it got on its FIRST review
    first_rating: std::collections::HashMap<String, u8>,
}

/// One day loop: watch (`tokens_per_day` bare encounters) then review
/// `reviews_per_day` cards from `assemble_session`, graded against the
/// model's own retrievability (a perfectly calibrated learner).
fn simulate(
    days: i64,
    tokens_per_day: usize,
    reviews_per_day: usize,
    vocab: usize,
    keep_watching: bool,
    seed: u64,
    weights: DepthWeights,
) -> SimOut {
    let cdf = zipf_cdf(vocab);
    let mut rng = Rng(seed);
    let mut encounters: Vec<TokenEncounter> = Vec::new();
    let mut reviews: Vec<ReviewEvent> = Vec::new();
    let mut review_days: std::collections::HashMap<String, Vec<i64>> = Default::default();
    let mut backlog_trace = Vec::new();
    let mut t_alt_days_trace = Vec::new();
    let mut seen: std::collections::HashSet<String> = Default::default();
    let mut first_timer_trace = Vec::new();
    let mut first_rating: std::collections::HashMap<String, u8> = Default::default();

    for day in 0..days {
        let watch_at = START + day * DAY_MS + 12 * 3_600_000;
        let review_at = START + day * DAY_MS + 20 * 3_600_000;

        if keep_watching || day == 0 {
            let n = if keep_watching { tokens_per_day } else { tokens_per_day * 30 };
            for i in 0..n {
                let lemma = format!("w{:05}", draw(&cdf, rng.unit()));
                seen.insert(lemma.clone());
                encounters.push(enc(&lemma, watch_at + i as i64 * 1000, "watch:sim"));
            }
        }

        let deck = build_w(&encounters, &reviews, weights);
        let throughput = deck.throughput_per_day(review_at, 14, 20.0);

        // Backlog exactly as assemble_session computes it, for the trace.
        let mut backlog = 0usize;
        for ((_, dir), cards) in deck.cards.iter() {
            if *dir != Direction::Comprehension {
                continue;
            }
            let senses = cards.presentable_senses(3);
            if senses.is_empty() {
                continue;
            }
            if senses.iter().any(|(_, s)| retrievability(s, review_at) < 0.9) {
                backlog += 1;
            }
        }
        backlog_trace.push(backlog);
        t_alt_days_trace.push(backlog as f64 / (throughput.max(0.1) * 2.0));

        let session = assemble_session(
            &deck,
            Direction::Comprehension,
            reviews_per_day,
            review_at,
            throughput,
            (day as u64).wrapping_mul(0x9E37_79B9),
            EXPLORATION_SHARE,
            |_| false,
        );

        let mut first_timers = 0usize;
        for (i, card) in session.iter().enumerate() {
            if !review_days.contains_key(&card.lemma) {
                first_timers += 1;
            }
            let state_r = card.senses.iter().map(|s| s.retrievability).fold(0.0, f64::max);
            let rating = if rng.unit() < state_r { 3 } else { 1 };
            let at = review_at + i as i64 * 20_000;
            first_rating.entry(card.lemma.clone()).or_insert(rating);
            reviews.push(rev(&card.lemma, at, rating));
            review_days.entry(card.lemma.clone()).or_default().push(day);
        }
        first_timer_trace.push((session.len(), first_timers));
    }

    SimOut {
        review_days,
        backlog_trace,
        t_alt_days_trace,
        distinct_seen: seen.len(),
        first_timer_trace,
        first_rating,
    }
}

fn report(name: &str, out: &SimOut, days: i64) {
    let total = out.review_days.len();
    let mut counts: Vec<usize> = out.review_days.values().map(|v| v.len()).collect();
    counts.sort_unstable();
    let once = counts.iter().filter(|c| **c == 1).count();
    let twice_plus = counts.iter().filter(|c| **c >= 2).count();
    let three_plus = counts.iter().filter(|c| **c >= 3).count();

    let mut gaps: Vec<i64> = out
        .review_days
        .values()
        .filter(|v| v.len() >= 2)
        .map(|v| v[1] - v[0])
        .collect();
    gaps.sort_unstable();
    let median_gap = gaps.get(gaps.len() / 2).copied().unwrap_or(-1);

    let total_reviews: usize = counts.iter().sum();

    println!("\n=== {name} ({days} days) ===");
    println!("distinct lemmas encountered : {}", out.distinct_seen);
    println!("total ratings issued        : {total_reviews}");
    println!("distinct words reviewed     : {total}");
    println!(
        "reviewed exactly once       : {once} ({:.1}%)",
        100.0 * once as f64 / total.max(1) as f64
    );
    println!(
        "reviewed 2+ times           : {twice_plus} ({:.1}%)",
        100.0 * twice_plus as f64 / total.max(1) as f64
    );
    println!(
        "reviewed 3+ times           : {three_plus} ({:.1}%)",
        100.0 * three_plus as f64 / total.max(1) as f64
    );
    println!("median days to 2nd review   : {median_gap}");
    println!(
        "backlog  day1/mid/end       : {} / {} / {}",
        out.backlog_trace.first().unwrap_or(&0),
        out.backlog_trace[out.backlog_trace.len() / 2],
        out.backlog_trace.last().unwrap_or(&0)
    );
    println!(
        "t_alt(d) day1/mid/end       : {:.1} / {:.1} / {:.1}",
        out.t_alt_days_trace.first().unwrap_or(&0.0),
        out.t_alt_days_trace[out.t_alt_days_trace.len() / 2],
        out.t_alt_days_trace.last().unwrap_or(&0.0)
    );
    let share = |w: &[(usize, usize)]| -> f64 {
        let (slots, firsts): (usize, usize) =
            w.iter().fold((0, 0), |(a, b), (s, f)| (a + s, b + f));
        100.0 * firsts as f64 / slots.max(1) as f64
    };
    // Did passing punish the card? Split the population by its FIRST grade.
    let mut pass_n = 0usize;
    let mut pass_returned = 0usize;
    let mut fail_n = 0usize;
    let mut fail_returned = 0usize;
    for (lemma, days) in out.review_days.iter() {
        // only words whose first review left >=30 days of runway to come back
        if days[0] > 60 {
            continue;
        }
        match out.first_rating.get(lemma) {
            Some(3) => {
                pass_n += 1;
                if days.len() >= 2 {
                    pass_returned += 1;
                }
            }
            Some(1) => {
                fail_n += 1;
                if days.len() >= 2 {
                    fail_returned += 1;
                }
            }
            _ => {}
        }
    }
    println!(
        "first grade PASS -> seen again: {}/{} ({:.0}%)",
        pass_returned,
        pass_n,
        100.0 * pass_returned as f64 / pass_n.max(1) as f64
    );
    println!(
        "first grade FAIL -> seen again: {}/{} ({:.0}%)",
        fail_returned,
        fail_n,
        100.0 * fail_returned as f64 / fail_n.max(1) as f64
    );
    let t = &out.first_timer_trace;
    let n = t.len();
    println!(
        "session slots to NEW words  : {:.0}% (wk1) -> {:.0}% (mid) -> {:.0}% (last 14d)",
        share(&t[..7.min(n)]),
        share(&t[n / 2..(n / 2 + 7).min(n)]),
        share(&t[n.saturating_sub(14)..])
    );
}

#[test]
fn sv45_triage_repetition_under_continuous_watching() {
    let days = 90;
    let a = simulate(days, 300, 20, 4000, true, 0x1234_5678, DepthWeights::default());
    report("A. active learner, watching daily (SHIPPED weights, seed 0.02d)", &a, days);

    let b = simulate(days, 300, 20, 4000, false, 0x1234_5678, DepthWeights::default());
    report("B. control: watched once on day 0, never again", &b, days);

    let c = simulate(days, 300, 20, 4000, true, 0x1234_5678, DepthWeights::ANCHORED);
    report("C. active learner, ANCHORED weights (seed 0.4872d)", &c, days);
}

/// Mechanism probe: rank cards of differing maturity, each reviewed at its own
/// due point (R = 0.9) `n` times and then left `overdue_days` past due.
#[test]
fn sv45_mechanism_urgency_vs_maturity_across_t_alt() {
    use savi_core::review::{due_at_ms, urgency};

    let now = START + 4000 * DAY_MS;

    // Build a card reviewed `n` times, each review taken exactly when the card
    // came due, with the last review placed so the card is `overdue_days` past
    // due at `now`.
    let make = |n: usize, overdue_days: f64| -> (f64, f64, savi_core::review::PairState) {
        let mut encounters = Vec::new();
        let mut reviews: Vec<ReviewEvent> = Vec::new();
        let heard = START;
        encounters.push(enc("x", heard, "watch:sim"));
        let mut at = heard + 60_000;
        for _ in 0..n {
            reviews.push(rev("x", at, 3));
            let deck = build(&encounters, &reviews);
            let cards = deck.cards.get(&("x".to_string(), Direction::Comprehension)).unwrap();
            let (_, st) = cards.presentable_senses(3)[0];
            at = due_at_ms(st);
        }
        // Shift the whole history so the card sits `overdue_days` past due at `now`.
        let deck = build(&encounters, &reviews);
        let cards = deck.cards.get(&("x".to_string(), Direction::Comprehension)).unwrap();
        let (_, st) = cards.presentable_senses(3)[0];
        let target_anchor = now - (due_at_ms(st) - st.anchor_ms) - (overdue_days * DAY_MS as f64) as i64;
        let shift = target_anchor - st.anchor_ms;
        for e in encounters.iter_mut() {
            e.occurred_at_ms += shift;
        }
        for r in reviews.iter_mut() {
            r.occurred_at_ms += shift;
        }
        let deck = build(&encounters, &reviews);
        let cards = deck.cards.get(&("x".to_string(), Direction::Comprehension)).unwrap();
        let (_, st) = cards.presentable_senses(3)[0];
        (st.stability, retrievability(st, now), *st)
    };

    for overdue in [0.0_f64, 30.0] {
        println!("\n=== urgency by maturity, {overdue:.0} days past due, across t_alt ===");
        print!("{:<26} {:>8} {:>6}", "card", "S(d)", "R");
        for t in [1.0_f64, 7.0, 30.0, 70.0] {
            print!("{:>11}", format!("t_alt={t:.0}d"));
        }
        println!();

        // never-reviewed passive card, heard `overdue` days + 1 ago
        {
            let heard = now - ((overdue + 1.0) * DAY_MS as f64) as i64;
            let deck = build(&[enc("x", heard, "watch:sim")], &[]);
            let cards = deck.cards.get(&("x".to_string(), Direction::Comprehension)).unwrap();
            let (_, st) = cards.presentable_senses(3)[0];
            print!("{:<26} {:>8.3} {:>6.3}", "heard once, NEVER rev'd", st.stability, retrievability(st, now));
            for t in [1.0_f64, 7.0, 30.0, 70.0] {
                print!("{:>11.3}", urgency(st, now, now + (t * DAY_MS as f64) as i64));
            }
            println!();
        }

        for n in [1usize, 2, 3, 5] {
            let (s_days, r, st) = make(n, overdue);
            print!("{:<26} {:>8.2} {:>6.3}", format!("reviewed {n}x, at due"), s_days, r);
            for t in [1.0_f64, 7.0, 30.0, 70.0] {
                print!("{:>11.3}", urgency(&st, now, now + (t * DAY_MS as f64) as i64));
            }
            println!();
        }
    }
    println!("\n(ranking picks the LARGEST urgency)");
}
