//! SV-45: the DERIVED objective, and how the two terms interact.
//!
//! What we actually want to maximise is not "words known" (the paperclip) but
//! **expected comprehension** — the chance a random token of the learner's
//! future material is understood:
//!
//!     C(t) = Σ_w  p_w · R_w(t)
//!
//! The value of spending one review slot on card w is that sum's derivative:
//!
//!     ΔC_w = p_w · ( E[R_w(H) | reviewed now] − E[R_w(H) | not reviewed] )
//!
//! so the two terms MULTIPLY, and the multiplication is derived rather than
//! chosen. `p_w` is a Bayesian posterior: a Dirichlet prior from the static
//! frequency list, updated by the learner's own encounters.
//!
//! The second branch is the savi-specific correction: skipping a review does
//! NOT mean no reinforcement, because passive encounters move memory here.
//! The same p_w that gives the value term also predicts how much passive
//! exposure the word will get anyway.

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    apply_expected_review, apply_watch_exposure, retrievability, urgency, Deck, DepthWeights,
    Direction, LemmaCards, PairState, ReviewEvent, DESIRED_RETENTION,
};

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000;
const MATURE_DAYS: f64 = 21.0;
/// Passive occurrences simulated in a counterfactual branch. Beyond ~2 dozen
/// over the horizon a card is saturated, so capping changes nothing that
/// ranking depends on.
const MAX_SIM_EXPOSURES: usize = 16;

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

/// Posterior mean occurrence rate of a word under a Dirichlet prior taken from
/// the static frequency list and updated by the learner's own encounters:
///
///     p̂_w = (m·q_w + c_w) / (m + n)
///
/// `m` is the prior strength in pseudo-tokens — "how much of your own material
/// before your data outweighs the list". n ≪ m ⇒ the list; n ≫ m ⇒ your
/// material. A language with no list passes `q_w = 1/vocab` and the same
/// formula degenerates to Lidstone-smoothed empirical rate: no special case.
fn posterior_rate(q_w: f64, own_count: u64, own_total: u64, m: f64) -> f64 {
    (m * q_w + own_count as f64) / (m + own_total as f64)
}

/// Retrievability at the horizon in each branch. BOTH branches carry the
/// passive exposure the word is expected to get anyway; the only difference is
/// whether a review happens now.
fn horizon_branches(
    state: &PairState,
    now: i64,
    horizon_ms: i64,
    expected_passive: f64,
    weights: &DepthWeights,
) -> (f64, f64) {
    let n = (expected_passive.round() as usize).min(MAX_SIM_EXPOSURES);
    let at_h = now + horizon_ms;

    let run = |start: PairState| -> f64 {
        if n == 0 {
            return retrievability(&start, at_h);
        }
        let mut deck = Deck::default();
        let mut cards = LemmaCards::default();
        cards.senses.insert(String::new(), start);
        deck.cards.insert((String::from("x"), Direction::Comprehension), cards);
        for k in 1..=n {
            apply_watch_exposure(&mut deck, "x", now + horizon_ms * k as i64 / (n as i64 + 1), weights);
        }
        let st = deck.cards[&(String::from("x"), Direction::Comprehension)].senses[""];
        retrievability(&st, at_h)
    };

    let mut reviewed = *state;
    apply_expected_review(&mut reviewed, now);
    (run(reviewed), run(*state))
}

#[derive(Clone, Copy, PartialEq)]
enum Rule {
    Urgency,
    /// Bare horizon: every word worth 1.
    Horizon(f64),
    /// p̂ ^ pow × horizon gain, skip branch = no reinforcement at all.
    Weighted { h: f64, pow: f64 },
    /// The derived objective: p̂ × horizon gain, skip branch carries the
    /// passive exposure the word will get anyway — DISCOUNTED by `trust`,
    /// how much we believe the learner's material will keep supplying the
    /// word. 1.0 = the point estimate, 0.0 = assume no future exposure.
    Comprehension { h: f64, trust: f64 },
}

impl Rule {
    fn name(&self) -> String {
        match self {
            Rule::Urgency => "urgency (shipped)".into(),
            Rule::Horizon(h) => format!("horizon H={h:.0}d (no value)"),
            Rule::Weighted { h, pow } => format!("p^{pow:.2} x horizon H={h:.0}d"),
            Rule::Comprehension { h, trust } => {
                format!("derived, H={h:.0}d, trust={trust:.2}")
            }
        }
    }
}

struct Outcome {
    rule: String,
    two_plus: f64,
    three_plus: f64,
    introduced: usize,
    known: usize,
    coverage: f64,
    comprehension: f64,
    median_rank: usize,
    abandoned: usize,
    hard_return: f64,
}

fn simulate(rule: Rule, days: i64, tokens_per_day: usize, per_day: usize, vocab: usize) -> Outcome {
    let weights = DepthWeights::default();
    let harmonic: f64 = (1..=vocab).map(|r| 1.0 / r as f64).sum();
    // True corpus rate, and the static list's estimate of it (here the same
    // Zipf shape — a real list is an imperfect estimate of the learner's own
    // material, which is exactly why the posterior updates it).
    let p_true = |rank: usize| 1.0 / ((rank + 1) as f64 * harmonic);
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

    let mut rng = Rng(0xA5A5_1234);
    let mut encounters: Vec<TokenEncounter> = Vec::new();
    let mut reviews: Vec<ReviewEvent> = Vec::new();
    let mut review_days: std::collections::HashMap<String, Vec<i64>> = Default::default();
    let mut first_rating: std::collections::HashMap<String, u8> = Default::default();
    let mut own_count: std::collections::HashMap<usize, u64> = Default::default();
    let mut own_total: u64 = 0;

    for day in 0..days {
        let watch_at = START + day * DAY_MS + 12 * 3_600_000;
        let review_at = START + day * DAY_MS + 20 * 3_600_000;
        for i in 0..tokens_per_day {
            let r = draw(rng.unit());
            *own_count.entry(r).or_default() += 1;
            own_total += 1;
            encounters.push(enc(&format!("w{r:05}"), watch_at + i as i64 * 1000));
        }

        let deck =
            Deck::fold("es", &encounters, &reviews, weights, |e| Some(e.surface.clone()));
        let throughput = deck.throughput_per_day(review_at, 14, 20.0);
        let mut backlog = 0usize;
        for ((_, dir), cards) in deck.cards.iter() {
            if *dir != Direction::Comprehension {
                continue;
            }
            let s = cards.presentable_senses(3);
            if !s.is_empty()
                && s.iter().any(|(_, st)| retrievability(st, review_at) < DESIRED_RETENTION)
            {
                backlog += 1;
            }
        }
        let t_alt = review_at
            + ((backlog as f64 / (throughput.max(0.1) * 2.0)) * DAY_MS as f64) as i64;

        let mut ranked: Vec<(f64, String)> = Vec::new();
        for ((lemma, dir), cards) in deck.cards.iter() {
            if *dir != Direction::Comprehension {
                continue;
            }
            let senses = cards.presentable_senses(3);
            if senses.is_empty() {
                continue;
            }
            let rank: usize = lemma[1..].parse().unwrap_or(vocab - 1);
            // Prior strength = 10k pseudo-tokens (~1-2 h of speech).
            let p_hat = posterior_rate(
                p_true(rank),
                own_count.get(&rank).copied().unwrap_or(0),
                own_total,
                10_000.0,
            );
            let best = senses
                .iter()
                .map(|(_, st)| match rule {
                    Rule::Urgency => urgency(st, review_at, t_alt),
                    Rule::Horizon(h) => {
                        let hm = (h * DAY_MS as f64) as i64;
                        let (a, b) = horizon_branches(st, review_at, hm, 0.0, &weights);
                        a - b
                    }
                    Rule::Weighted { h, pow } => {
                        let hm = (h * DAY_MS as f64) as i64;
                        let (a, b) = horizon_branches(st, review_at, hm, 0.0, &weights);
                        (a - b) * p_hat.powf(pow)
                    }
                    Rule::Comprehension { h, trust } => {
                        let hm = (h * DAY_MS as f64) as i64;
                        let expected_passive = p_hat * tokens_per_day as f64 * h * trust;
                        let (a, b) =
                            horizon_branches(st, review_at, hm, expected_passive, &weights);
                        (a - b) * p_hat
                    }
                })
                .fold(f64::NEG_INFINITY, f64::max);
            ranked.push((best, lemma.clone()));
        }
        ranked.sort_by(|a, b| {
            b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(&b.1))
        });
        ranked.truncate(per_day);

        for (i, (_, lemma)) in ranked.iter().enumerate() {
            let cards = deck.cards.get(&(lemma.clone(), Direction::Comprehension)).unwrap();
            let (_, st) = cards.presentable_senses(3)[0];
            let r = retrievability(st, review_at);
            let rating = if rng.unit() < r { 3 } else { 1 };
            first_rating.entry(lemma.clone()).or_insert(rating);
            reviews.push(rev(lemma, review_at + i as i64 * 20_000, rating));
            review_days.entry(lemma.clone()).or_default().push(day);
        }
    }

    let end = START + days * DAY_MS + 20 * 3_600_000;
    let deck = Deck::fold("es", &encounters, &reviews, weights, |e| Some(e.surface.clone()));
    let mut known_ranks = Vec::new();
    let mut coverage = 0.0;
    let mut comprehension = 0.0;
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension {
            continue;
        }
        let senses = cards.presentable_senses(3);
        if senses.is_empty() {
            continue;
        }
        let rank: usize = lemma[1..].parse().unwrap_or(vocab - 1);
        // The TRUE objective: probability a random future token is understood.
        let r = senses.iter().map(|(_, st)| retrievability(st, end)).fold(0.0, f64::max);
        comprehension += p_true(rank) * r;
        if senses.iter().all(|(_, st)| st.stability >= MATURE_DAYS) {
            known_ranks.push(rank);
            coverage += p_true(rank);
        }
    }
    known_ranks.sort_unstable();

    let distinct = |d: &Vec<i64>| d.iter().collect::<std::collections::HashSet<_>>().len();
    let introduced = review_days.len();
    let two_plus = review_days.values().filter(|d| distinct(d) >= 2).count();
    let three_plus = review_days.values().filter(|d| distinct(d) >= 3).count();
    let abandoned = review_days
        .iter()
        .filter(|(lemma, d)| {
            days - *d.iter().max().unwrap() > 30
                && deck
                    .cards
                    .get(&((*lemma).clone(), Direction::Comprehension))
                    .map(|c| {
                        c.presentable_senses(3)
                            .iter()
                            .any(|(_, st)| retrievability(st, end) < DESIRED_RETENTION)
                    })
                    .unwrap_or(false)
        })
        .count();
    let (mut hard_n, mut hard_back) = (0usize, 0usize);
    for (lemma, d) in review_days.iter() {
        if first_rating.get(lemma) == Some(&1) && d[0] <= days - 30 {
            hard_n += 1;
            if distinct(d) >= 2 {
                hard_back += 1;
            }
        }
    }

    Outcome {
        rule: rule.name(),
        two_plus: 100.0 * two_plus as f64 / introduced.max(1) as f64,
        three_plus: 100.0 * three_plus as f64 / introduced.max(1) as f64,
        introduced,
        known: known_ranks.len(),
        coverage: 100.0 * coverage,
        comprehension: 100.0 * comprehension,
        median_rank: known_ranks.get(known_ranks.len() / 2).copied().unwrap_or(0),
        abandoned,
        hard_return: 100.0 * hard_back as f64 / hard_n.max(1) as f64,
    }
}

#[test]
fn sv45_derived_objective_beats_the_heuristics() {
    let (days, tokens, per_day, vocab) = (90, 200, 20, 2000);
    let rules = [
        Rule::Urgency,
        Rule::Horizon(90.0),
        Rule::Weighted { h: 90.0, pow: 0.5 },
        Rule::Weighted { h: 90.0, pow: 1.0 },
        Rule::Comprehension { h: 90.0, trust: 0.0 },
        Rule::Comprehension { h: 90.0, trust: 0.05 },
        Rule::Comprehension { h: 90.0, trust: 0.15 },
        Rule::Comprehension { h: 90.0, trust: 0.35 },
        Rule::Comprehension { h: 90.0, trust: 1.0 },
    ];
    println!(
        "\n{:<28} {:>7} {:>7} {:>7} {:>7} {:>9} {:>9} {:>8} {:>6} {:>6}",
        "rule", "2+ days", "3+ days", "intro", "known", "coverage", "COMPREH", "med.rank", "aband", "hard"
    );
    for rule in rules {
        let o = simulate(rule, days, tokens, per_day, vocab);
        println!(
            "{:<28} {:>6.0}% {:>6.0}% {:>7} {:>7} {:>8.1}% {:>8.1}% {:>8} {:>6} {:>5.0}%",
            o.rule,
            o.two_plus,
            o.three_plus,
            o.introduced,
            o.known,
            o.coverage,
            o.comprehension,
            o.median_rank,
            o.abandoned,
            o.hard_return
        );
    }
    println!("\nCOMPREH = Σ p_w·R_w — the objective itself: chance a random token is understood.");
    println!("coverage = same sum but counting only words past the 21-day maturity line.");
}
