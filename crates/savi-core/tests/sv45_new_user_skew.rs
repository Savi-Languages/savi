//! SV-45: does a thin watch history let show-specific junk (character names,
//! catchphrases, one-series jargon) hijack the value term?
//!
//! The learner watches ONE show for 90 days. Its vocabulary is the general
//! language plus 20 "show words" that are frequent on screen and worth nothing
//! outside it. A rule that spends review slots on those is over-fitting the
//! learner's sample; the honest outcome metric is comprehension of the GENERAL
//! language, which is what they are actually learning.

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    apply_expected_review, retrievability, Deck, DepthWeights, Direction, ReviewEvent,
};

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000;
const GENERAL: usize = 2000;
const SHOW_WORDS: usize = 20;
/// Share of on-screen tokens that are show-specific junk.
const SHOW_SHARE: f64 = 0.10;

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

#[derive(Clone, Copy)]
struct Cfg {
    /// Dirichlet prior strength in pseudo-tokens.
    m: f64,
    /// Count DISTINCT EXPOSURE DAYS instead of raw occurrences — one episode
    /// saying a name 40 times is one day of evidence, not 40.
    by_day: bool,
    /// No usable frequency list (the Japanese case): flat prior.
    flat_prior: bool,
}

fn run(cfg: Cfg, days: i64, tokens_per_day: usize, per_day: usize) -> (f64, f64, usize) {
    let weights = DepthWeights::default();
    let harmonic: f64 = (1..=GENERAL).map(|r| 1.0 / r as f64).sum();
    let p_general = |rank: usize| 1.0 / ((rank + 1) as f64 * harmonic);

    // Prior: the static list knows the general language and nothing else.
    // Unlisted words share a small floor mass.
    let floor = 1e-6;
    let q = |lemma: &str| -> f64 {
        if let Some(r) = lemma.strip_prefix('g') {
            if cfg.flat_prior {
                1.0 / (GENERAL + SHOW_WORDS) as f64
            } else {
                p_general(r.parse::<usize>().unwrap())
            }
        } else if cfg.flat_prior {
            1.0 / (GENERAL + SHOW_WORDS) as f64
        } else {
            floor
        }
    };

    let cdf: Vec<f64> = {
        let mut acc = 0.0;
        (1..=GENERAL)
            .map(|r| {
                acc += 1.0 / r as f64;
                acc / harmonic
            })
            .collect()
    };

    let mut rng = Rng(0xBEEF_0001);
    let mut encounters: Vec<TokenEncounter> = Vec::new();
    let mut reviews: Vec<ReviewEvent> = Vec::new();
    let mut raw: std::collections::HashMap<String, u64> = Default::default();
    let mut day_seen: std::collections::HashMap<String, std::collections::HashSet<i64>> =
        Default::default();
    let mut total_raw: u64 = 0;
    let mut total_days: u64 = 0;
    let mut show_slots = 0usize;
    let mut slots = 0usize;

    for day in 0..days {
        let watch_at = START + day * DAY_MS + 12 * 3_600_000;
        let review_at = START + day * DAY_MS + 20 * 3_600_000;
        for i in 0..tokens_per_day {
            let lemma = if rng.unit() < SHOW_SHARE {
                format!("s{:03}", (rng.next_u64() % SHOW_WORDS as u64))
            } else {
                let u = rng.unit();
                let r = match cdf.binary_search_by(|c| c.partial_cmp(&u).unwrap()) {
                    Ok(i) => i,
                    Err(i) => i.min(GENERAL - 1),
                };
                format!("g{r:05}")
            };
            *raw.entry(lemma.clone()).or_default() += 1;
            total_raw += 1;
            if day_seen.entry(lemma.clone()).or_default().insert(day) {
                total_days += 1;
            }
            encounters.push(enc(&lemma, watch_at + i as i64 * 1000));
        }

        let deck =
            Deck::fold("es", &encounters, &reviews, weights, |e| Some(e.surface.clone()));

        let mut ranked: Vec<(f64, String)> = Vec::new();
        for ((lemma, dir), cards) in deck.cards.iter() {
            if *dir != Direction::Comprehension {
                continue;
            }
            let senses = cards.presentable_senses(3);
            if senses.is_empty() {
                continue;
            }
            let (c, n) = if cfg.by_day {
                (day_seen.get(lemma).map(|s| s.len() as u64).unwrap_or(0), total_days)
            } else {
                (raw.get(lemma).copied().unwrap_or(0), total_raw)
            };
            let p_hat = (cfg.m * q(lemma) + c as f64) / (cfg.m + n as f64);
            let h_ms = 90 * DAY_MS;
            let best = senses
                .iter()
                .map(|(_, st)| {
                    let mut reviewed = *(*st);
                    apply_expected_review(&mut reviewed, review_at);
                    let at = review_at + h_ms;
                    (retrievability(&reviewed, at) - retrievability(st, at)) * p_hat
                })
                .fold(f64::NEG_INFINITY, f64::max);
            ranked.push((best, lemma.clone()));
        }
        ranked.sort_by(|a, b| {
            b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(&b.1))
        });
        ranked.truncate(per_day);

        for (i, (_, lemma)) in ranked.iter().enumerate() {
            slots += 1;
            if lemma.starts_with('s') {
                show_slots += 1;
            }
            let cards = deck.cards.get(&(lemma.clone(), Direction::Comprehension)).unwrap();
            let (_, st) = cards.presentable_senses(3)[0];
            let r = retrievability(st, review_at);
            let rating = if rng.unit() < r { 3 } else { 1 };
            reviews.push(rev(lemma, review_at + i as i64 * 20_000, rating));
        }
    }

    let end = START + days * DAY_MS + 20 * 3_600_000;
    let deck = Deck::fold("es", &encounters, &reviews, weights, |e| Some(e.surface.clone()));
    let mut general_comprehension = 0.0;
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension {
            continue;
        }
        let Some(r) = lemma.strip_prefix('g') else { continue };
        let senses = cards.presentable_senses(3);
        if senses.is_empty() {
            continue;
        }
        let rr = senses.iter().map(|(_, st)| retrievability(st, end)).fold(0.0, f64::max);
        general_comprehension += p_general(r.parse::<usize>().unwrap()) * rr;
    }

    (
        100.0 * show_slots as f64 / slots.max(1) as f64,
        100.0 * general_comprehension,
        show_slots,
    )
}

#[test]
fn sv45_show_specific_junk_does_not_hijack_the_value_term() {
    println!("\nShow-specific junk is {:.0}% of on-screen tokens and worth ZERO outside the show.", 100.0 * SHOW_SHARE);
    println!("A rule immune to sample skew should spend ~0% of review slots on it.\n");
    println!(
        "{:<44} {:>12} {:>16}",
        "config", "slots on junk", "general compreh."
    );
    for (label, cfg) in [
        ("raw counts, weak prior m=1k (list)", Cfg { m: 1_000.0, by_day: false, flat_prior: false }),
        ("raw counts, m=10k (list)", Cfg { m: 10_000.0, by_day: false, flat_prior: false }),
        ("raw counts, m=50k (list)", Cfg { m: 50_000.0, by_day: false, flat_prior: false }),
        ("EXPOSURE-DAY counts, m=10k (list)", Cfg { m: 10_000.0, by_day: true, flat_prior: false }),
        ("raw counts, m=10k, NO LIST (ja case)", Cfg { m: 10_000.0, by_day: false, flat_prior: true }),
        ("EXPOSURE-DAY counts, m=10k, NO LIST", Cfg { m: 10_000.0, by_day: true, flat_prior: true }),
    ] {
        let (share, compr, n) = run(cfg, 90, 200, 20);
        println!("{label:<44} {:>10.1}% ({n:>4}) {:>14.1}%", share, compr);
    }
}
