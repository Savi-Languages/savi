//! SV-45 design exploration: does a horizon objective fix the starvation
//! WITHOUT introducing proxy-gaming ("paperclip") behaviour?
//!
//! Compares selection rules under one identical simulated learner. Every rule
//! scores a card and takes the top N; only the score function differs.
//!
//! The anti-paperclip metric is deliberately NOT "words known". It is
//! frequency-weighted COVERAGE — the share of running text the learner
//! understands — because a rule that learns 300 rare words while dropping
//! 30 common ones optimises the count and loses the product.

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    apply_expected_review, retrievability, urgency, Deck, DepthWeights, Direction, PairState,
    ReviewEvent, DESIRED_RETENTION,
};

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000;
const MATURE_DAYS: f64 = 21.0;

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

#[derive(Clone, Copy, PartialEq)]
enum Rule {
    /// Today's shipped rule.
    Urgency,
    /// E[R at now+H | review now] - R(now+H | skip).
    Horizon(f64),
    /// Horizon gain weighted by how often the word actually occurs.
    HorizonByValue(f64),
    /// Mean retrievability over [now, now+H] rather than the value at the
    /// endpoint — removes the endpoint cliff.
    HorizonIntegral(f64),
    HorizonIntegralByValue(f64),
    /// Value weighting damped by an exponent — 1.0 is full 1/rank, 0.0 is none.
    HorizonByValuePow(f64, f64),
}

impl Rule {
    fn name(&self) -> String {
        match self {
            Rule::Urgency => "urgency (shipped)".into(),
            Rule::Horizon(h) => format!("horizon H={h:.0}d"),
            Rule::HorizonByValue(h) => format!("horizon H={h:.0}d x value"),
            Rule::HorizonIntegral(h) => format!("integral H={h:.0}d"),
            Rule::HorizonIntegralByValue(h) => format!("integral H={h:.0}d x value"),
            Rule::HorizonByValuePow(h, p) => format!("horizon H={h:.0}d x value^{p:.2}"),
        }
    }
}

/// Expected retrievability at `at` if the card is reviewed now, minus what it
/// would be if skipped. Bounded in [0, 1] by construction — no unit blowup.
fn horizon_gain(state: &PairState, now: i64, horizon_ms: i64) -> f64 {
    let mut reviewed = *state;
    apply_expected_review(&mut reviewed, now);
    let at = now + horizon_ms;
    retrievability(&reviewed, at) - retrievability(state, at)
}

/// Mean retrievability over [now, now+H], reviewed minus skipped. Sampled;
/// the shape matters, not the quadrature.
fn horizon_integral_gain(state: &PairState, now: i64, horizon_ms: i64) -> f64 {
    const STEPS: i64 = 16;
    let mut reviewed = *state;
    apply_expected_review(&mut reviewed, now);
    let mut acc = 0.0;
    for k in 1..=STEPS {
        let at = now + horizon_ms * k / STEPS;
        acc += retrievability(&reviewed, at) - retrievability(state, at);
    }
    acc / STEPS as f64
}

/// Token share of a Zipf(1/r) corpus carried by rank `r` (0-based).
fn token_share(rank: usize, vocab: usize, harmonic: f64) -> f64 {
    1.0 / ((rank + 1) as f64 * harmonic) * vocab as f64 / vocab as f64
}

fn score(
    rule: Rule,
    state: &PairState,
    now: i64,
    t_alt_ms: i64,
    value: f64,
) -> f64 {
    match rule {
        Rule::Urgency => urgency(state, now, t_alt_ms),
        Rule::Horizon(h) => horizon_gain(state, now, (h * DAY_MS as f64) as i64),
        Rule::HorizonByValue(h) => horizon_gain(state, now, (h * DAY_MS as f64) as i64) * value,
        Rule::HorizonIntegral(h) => horizon_integral_gain(state, now, (h * DAY_MS as f64) as i64),
        Rule::HorizonIntegralByValue(h) => {
            horizon_integral_gain(state, now, (h * DAY_MS as f64) as i64) * value
        }
        Rule::HorizonByValuePow(h, p) => {
            horizon_gain(state, now, (h * DAY_MS as f64) as i64) * value.powf(p)
        }
    }
}

struct Outcome {
    rule: String,
    reviewed_2plus_days: f64,
    reviewed_3plus_days: f64,
    introduced: usize,
    known: usize,
    coverage: f64,
    median_known_rank: usize,
    abandoned: usize,
    new_share_first_wk: f64,
    new_share_last_wk: f64,
    /// Of words FAILED on their first review, what share came back on a later day?
    hard_word_return: f64,
    hard_n: usize,
}

fn simulate(rule: Rule, days: i64, tokens_per_day: usize, per_day: usize, vocab: usize) -> Outcome {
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
    let draw = |u: f64| -> usize {
        match cdf.binary_search_by(|c| c.partial_cmp(&u).unwrap()) {
            Ok(i) => i,
            Err(i) => i.min(vocab - 1),
        }
    };

    let mut rng = Rng(0xA5A5_1234);
    let mut encounters: Vec<TokenEncounter> = Vec::new();
    let mut reviews: Vec<ReviewEvent> = Vec::new();
    let mut review_days: std::collections::HashMap<String, Vec<i64>> = Default::default();
    let mut new_trace: Vec<(usize, usize)> = Vec::new();
    let mut first_rating: std::collections::HashMap<String, u8> = Default::default();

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
        let throughput = deck.throughput_per_day(review_at, 14, 20.0);

        // t_alt exactly as assemble_session derives it (urgency rule only).
        let mut backlog = 0usize;
        for ((_, dir), cards) in deck.cards.iter() {
            if *dir != Direction::Comprehension {
                continue;
            }
            let s = cards.presentable_senses(3);
            if !s.is_empty() && s.iter().any(|(_, st)| retrievability(st, review_at) < DESIRED_RETENTION) {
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
            let value = token_share(rank, vocab, harmonic);
            let best = senses
                .iter()
                .map(|(_, st)| score(rule, st, review_at, t_alt, value))
                .fold(f64::NEG_INFINITY, f64::max);
            ranked.push((best, lemma.clone()));
        }
        ranked.sort_by(|a, b| {
            b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(&b.1))
        });
        ranked.truncate(per_day);

        let mut new_count = 0usize;
        for (i, (_, lemma)) in ranked.iter().enumerate() {
            if !review_days.contains_key(lemma) {
                new_count += 1;
            }
            let cards = deck.cards.get(&(lemma.clone(), Direction::Comprehension)).unwrap();
            let (_, st) = cards.presentable_senses(3)[0];
            let r = retrievability(st, review_at);
            let rating = if rng.unit() < r { 3 } else { 1 };
            first_rating.entry(lemma.clone()).or_insert(rating);
            reviews.push(rev(lemma, review_at + i as i64 * 20_000, rating));
            review_days.entry(lemma.clone()).or_default().push(day);
        }
        new_trace.push((ranked.len(), new_count));
    }

    // Final state.
    let end = START + days * DAY_MS + 20 * 3_600_000;
    let deck = Deck::fold("es", &encounters, &reviews, DepthWeights::default(), |e| {
        Some(e.surface.clone())
    });
    let mut known_ranks: Vec<usize> = Vec::new();
    let mut coverage = 0.0;
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension {
            continue;
        }
        let senses = cards.presentable_senses(3);
        if senses.is_empty() || !senses.iter().all(|(_, st)| st.stability >= MATURE_DAYS) {
            continue;
        }
        let rank: usize = lemma[1..].parse().unwrap_or(vocab - 1);
        known_ranks.push(rank);
        coverage += token_share(rank, vocab, harmonic);
    }
    known_ranks.sort_unstable();

    let introduced = review_days.len();
    let two_plus = review_days
        .values()
        .filter(|d| d.iter().collect::<std::collections::HashSet<_>>().len() >= 2)
        .count();
    let three_plus = review_days
        .values()
        .filter(|d| d.iter().collect::<std::collections::HashSet<_>>().len() >= 3)
        .count();
    // Abandoned: introduced, still below retention at the end, and untouched
    // for the last 30 days.
    let abandoned = review_days
        .iter()
        .filter(|(lemma, d)| {
            let last = *d.iter().max().unwrap();
            if days - last <= 30 {
                return false;
            }
            deck.cards
                .get(&((*lemma).clone(), Direction::Comprehension))
                .map(|c| {
                    c.presentable_senses(3)
                        .iter()
                        .any(|(_, st)| retrievability(st, end) < DESIRED_RETENTION)
                })
                .unwrap_or(false)
        })
        .count();

    let mut hard_n = 0usize;
    let mut hard_back = 0usize;
    for (lemma, d) in review_days.iter() {
        if first_rating.get(lemma) != Some(&1) {
            continue;
        }
        // only words with >=30 days of runway left after introduction
        if d[0] > days - 30 {
            continue;
        }
        hard_n += 1;
        if d.iter().collect::<std::collections::HashSet<_>>().len() >= 2 {
            hard_back += 1;
        }
    }

    let share = |w: &[(usize, usize)]| -> f64 {
        let (s, f) = w.iter().fold((0usize, 0usize), |(a, b), (s, f)| (a + s, b + f));
        100.0 * f as f64 / s.max(1) as f64
    };
    let n = new_trace.len();

    Outcome {
        rule: rule.name(),
        reviewed_2plus_days: 100.0 * two_plus as f64 / introduced.max(1) as f64,
        reviewed_3plus_days: 100.0 * three_plus as f64 / introduced.max(1) as f64,
        introduced,
        known: known_ranks.len(),
        coverage: 100.0 * coverage,
        median_known_rank: known_ranks.get(known_ranks.len() / 2).copied().unwrap_or(0),
        abandoned,
        new_share_first_wk: share(&new_trace[..7.min(n)]),
        new_share_last_wk: share(&new_trace[n.saturating_sub(7)..]),
        hard_word_return: 100.0 * hard_back as f64 / hard_n.max(1) as f64,
        hard_n,
    }
}

#[test]
fn sv45_compare_selection_rules() {
    let days = 120;
    let rules = [
        Rule::Urgency,
        Rule::Horizon(7.0),
        Rule::Horizon(30.0),
        Rule::Horizon(90.0),
        Rule::Horizon(180.0),
        Rule::HorizonByValue(30.0),
        Rule::HorizonByValue(90.0),
        Rule::HorizonByValuePow(90.0, 0.25),
        Rule::HorizonByValuePow(90.0, 0.5),
    ];
    println!(
        "\n{:<24} {:>8} {:>8} {:>7} {:>7} {:>9} {:>8} {:>7} {:>13}",
        "rule", "2+ days", "3+ days", "intro", "known", "coverage", "med.rank", "aband", "new% 1st/last"
    );
    for rule in rules {
        let o = simulate(rule, days, 300, 20, 4000);
        println!(
            "{:<24} {:>7.0}% {:>7.0}% {:>7} {:>7} {:>8.1}% {:>8} {:>7} {:>6.0}/{:.0}%",
            o.rule,
            o.reviewed_2plus_days,
            o.reviewed_3plus_days,
            o.introduced,
            o.known,
            o.coverage,
            o.median_known_rank,
            o.abandoned,
            o.new_share_first_wk,
            o.new_share_last_wk
        );
        println!(
            "{:<24}   hard words (failed first) returning: {:.0}%  (n={})",
            "", o.hard_word_return, o.hard_n
        );
    }
    println!("\ncoverage = share of running text understood (Zipf corpus) — the anti-paperclip metric");
    println!("med.rank = median frequency rank of words reaching maturity (lower = more useful words)");
    println!("aband    = introduced, below retention, untouched 30+ days");
}
