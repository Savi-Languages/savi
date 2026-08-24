//! SV-45: the frontier sweep with the FITTED encounter distribution in the
//! skip branch, replacing the `trust` scalar — and an H sweep, since the
//! horizon and the fit window are coupled.
//!
//! K ~ NegBinomial fitted on the real log at H=14d (c = 0.635, r = 0.706;
//! `savi-cloud/examples/sv45_dispersion.rs`). Aggregating independent windows
//! adds the size parameter, so a horizon of H days uses r_H = r₁₄·(H/14) with
//! the mean scaling likewise. That independence across windows is optimistic —
//! real burstiness is correlated week to week — so longer H is the direction
//! this extrapolation is least trustworthy in, which is exactly what the
//! sweep is for.

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    apply_expected_review, apply_watch_exposure, retrievability, urgency, Deck, DepthWeights,
    Direction, LemmaCards, PairState, ReviewEvent, DESIRED_RETENTION,
};
use std::collections::HashMap;

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000;
const MATURE_DAYS: f64 = 21.0;
const KMAX: usize = 24;
/// Fitted on the real es log at a 14-day horizon.
const FIT_C: f64 = 0.635;
const FIT_R: f64 = 0.706;
const FIT_H_DAYS: f64 = 14.0;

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

fn lgamma(x: f64) -> f64 {
    const G: [f64; 9] = [
        0.999_999_999_999_809_93,
        676.520_368_121_885_1,
        -1259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    if x < 0.5 {
        return (std::f64::consts::PI / (std::f64::consts::PI * x).sin()).ln() - lgamma(1.0 - x);
    }
    let x = x - 1.0;
    let mut a = G[0];
    let t = x + 7.5;
    for (i, g) in G.iter().enumerate().skip(1) {
        a += g / (x + i as f64);
    }
    0.5 * (2.0 * std::f64::consts::PI).ln() + (x + 0.5) * t.ln() - t + a.ln()
}

fn nb_pmf(k: usize, mu: f64, r: f64) -> f64 {
    let mu = mu.max(1e-12);
    (lgamma(k as f64 + r) - lgamma(r) - lgamma(k as f64 + 1.0)
        + r * (r / (r + mu)).ln()
        + k as f64 * (mu / (r + mu)).ln())
    .exp()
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

/// R at the horizon after exactly `k` passive occurrences, for k = 0..=KMAX.
fn r_table(state: &PairState, now: i64, horizon_ms: i64, w: &DepthWeights) -> Vec<f64> {
    let at_h = now + horizon_ms;
    let mut out = Vec::with_capacity(KMAX + 1);
    out.push(retrievability(state, at_h));
    for k in 1..=KMAX {
        let mut d = Deck::default();
        let mut lc = LemmaCards::default();
        lc.senses.insert(String::new(), *state);
        d.cards.insert((String::from("x"), Direction::Comprehension), lc);
        for j in 1..=k {
            apply_watch_exposure(&mut d, "x", now + horizon_ms * j as i64 / (k as i64 + 1), w);
        }
        out.push(retrievability(
            &d.cards[&(String::from("x"), Direction::Comprehension)].senses[""],
            at_h,
        ));
    }
    out
}

/// Quantized state key, so the tables are computed once per shape rather than
/// once per card. Coarse on purpose: the prod fit found the implied discount
/// nearly invariant across graded card states.
fn key(state: &PairState, now: i64) -> (i64, i64, bool) {
    let s = (state.stability.max(1e-4).log2() * 2.0).round() as i64;
    let d = state.difficulty.round() as i64;
    let age = ((now - state.anchor_ms) as f64 / DAY_MS as f64).max(0.0);
    let _ = age;
    (s, d, state.reviews == 0)
}

#[derive(Clone, Copy, PartialEq)]
enum Rule {
    Urgency,
    /// Scalar trust, for reference against the earlier sweep.
    Trust { h: f64, trust: f64 },
    /// The fitted distribution: expectation over K in BOTH branches.
    Fitted { h: f64 },
    /// Fitted K for the encounter COUNT, plus an explicit efficacy factor on
    /// what each passive encounter is credited with. SV-23 measured observed
    /// recall FLAT across encounter counts (docs/review-algorithm.md), so the
    /// depth weights over-credit passive exposure relative to evidence. That
    /// is a different quantity from the accuracy of the count forecast, and
    /// belongs in a different place.
    FittedEff { h: f64, efficacy: f64 },
    /// As FittedEff, but the dispersion is NOT scaled with the horizon.
    /// r_H = r₁₄·(H/14) assumes independent windows; real watching is bursty
    /// and correlated week to week, so that scaling under-states the zeros at
    /// long H. Holding r fixed is the opposite bound. The truth is between,
    /// and 32 days of log cannot yet distinguish them.
    FittedCorr { h: f64, efficacy: f64 },
}

impl Rule {
    fn name(&self) -> String {
        match self {
            Rule::Urgency => "urgency (shipped)".into(),
            Rule::Trust { h, trust } => format!("scalar trust={trust:.2}, H={h:.0}d"),
            Rule::Fitted { h } => format!("FITTED K, H={h:.0}d"),
            Rule::FittedEff { h, efficacy } => {
                format!("FITTED K x eff={efficacy:.2}, H={h:.0}d")
            }
            Rule::FittedCorr { h, efficacy } => {
                format!("FITTED corr x eff={efficacy:.2}, H={h:.0}d")
            }
        }
    }
}

struct Out {
    rule: String,
    two: f64,
    three: f64,
    intro: usize,
    known: usize,
    coverage: f64,
    compreh: f64,
    med_rank: usize,
    aband: usize,
    hard: f64,
    pass_return: f64,
    pass_n: usize,
}

fn simulate(rule: Rule, days: i64, tokens_per_day: usize, per_day: usize, vocab: usize) -> Out {
    let w = DepthWeights::default();
    let harmonic: f64 = (1..=vocab).map(|r| 1.0 / r as f64).sum();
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
    let mut review_days: HashMap<String, Vec<i64>> = Default::default();
    let mut first_rating: HashMap<String, u8> = Default::default();
    let mut own: HashMap<usize, u64> = Default::default();
    let mut own_total: u64 = 0;

    for day in 0..days {
        let watch_at = START + day * DAY_MS + 12 * 3_600_000;
        let review_at = START + day * DAY_MS + 20 * 3_600_000;
        for i in 0..tokens_per_day {
            let r = draw(rng.unit());
            *own.entry(r).or_default() += 1;
            own_total += 1;
            encounters.push(enc(&format!("w{r:05}"), watch_at + i as i64 * 1000));
        }

        let deck = Deck::fold("es", &encounters, &reviews, w, |e| Some(e.surface.clone()));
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
        let t_alt =
            review_at + ((backlog as f64 / (throughput.max(0.1) * 2.0)) * DAY_MS as f64) as i64;

        let mut cache: HashMap<(i64, i64, bool, bool), Vec<f64>> = HashMap::new();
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
            let p_hat = (10_000.0 * p_true(rank) + own.get(&rank).copied().unwrap_or(0) as f64)
                / (10_000.0 + own_total as f64);

            let best = senses
                .iter()
                .map(|(_, st)| match rule {
                    Rule::Urgency => urgency(st, review_at, t_alt),
                    Rule::Trust { h, trust } => {
                        let hm = (h * DAY_MS as f64) as i64;
                        let n = ((p_hat * tokens_per_day as f64 * h * trust).round() as usize)
                            .min(KMAX);
                        let mut post = *(*st);
                        apply_expected_review(&mut post, review_at);
                        let a = r_table(&post, review_at, hm, &w)[n];
                        let b = r_table(st, review_at, hm, &w)[n];
                        (a - b) * p_hat
                    }
                    Rule::Fitted { h }
                    | Rule::FittedEff { h, .. }
                    | Rule::FittedCorr { h, .. } => {
                        let eff = match rule {
                            Rule::FittedEff { efficacy, .. }
                            | Rule::FittedCorr { efficacy, .. } => efficacy,
                            _ => 1.0,
                        };
                        // Efficacy scales what each passive encounter DOES,
                        // not how many arrive — applied to both branches,
                        // which differ only by the review at t=0.
                        let pw = DepthWeights {
                            bare_read: w.bare_read * eff,
                            bare_heard: w.bare_heard * eff,
                            bare_relisten: w.bare_relisten * eff,
                            ..w
                        };
                        let hm = (h * DAY_MS as f64) as i64;
                        let lambda = p_hat * tokens_per_day as f64 * h;
                        let mu = FIT_C * lambda;
                        let r_h = match rule {
                            Rule::FittedCorr { .. } => FIT_R,
                            _ => FIT_R * (h / FIT_H_DAYS),
                        };
                        let mut post = *(*st);
                        apply_expected_review(&mut post, review_at);
                        let (k0, k1) = (key(st, review_at), key(&post, review_at));
                        let tb = cache
                            .entry((k0.0, k0.1, k0.2, false))
                            .or_insert_with(|| r_table(st, review_at, hm, &pw))
                            .clone();
                        let ta = cache
                            .entry((k1.0, k1.1, k1.2, true))
                            .or_insert_with(|| r_table(&post, review_at, hm, &pw))
                            .clone();
                        let (mut ea, mut eb, mut mass) = (0.0, 0.0, 0.0);
                        for k in 0..=KMAX {
                            let pk = nb_pmf(k, mu, r_h);
                            ea += pk * ta[k];
                            eb += pk * tb[k];
                            mass += pk;
                        }
                        // Remaining mass sits at k > KMAX, where both branches
                        // are saturated: assign it the KMAX value.
                        let tail = (1.0 - mass).max(0.0);
                        ea += tail * ta[KMAX];
                        eb += tail * tb[KMAX];
                        (ea - eb) * p_hat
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
    let deck = Deck::fold("es", &encounters, &reviews, w, |e| Some(e.surface.clone()));
    let (mut known, mut coverage, mut compreh) = (Vec::new(), 0.0, 0.0);
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension {
            continue;
        }
        let senses = cards.presentable_senses(3);
        if senses.is_empty() {
            continue;
        }
        let rank: usize = lemma[1..].parse().unwrap_or(vocab - 1);
        let r = senses.iter().map(|(_, st)| retrievability(st, end)).fold(0.0, f64::max);
        compreh += p_true(rank) * r;
        if senses.iter().all(|(_, st)| st.stability >= MATURE_DAYS) {
            known.push(rank);
            coverage += p_true(rank);
        }
    }
    known.sort_unstable();
    let distinct = |d: &Vec<i64>| d.iter().collect::<std::collections::HashSet<_>>().len();
    let intro = review_days.len();
    let (mut hn, mut hb) = (0usize, 0usize);
    let (mut pn, mut pb) = (0usize, 0usize);
    for (l, d) in review_days.iter() {
        if d[0] > days - 30 {
            continue;
        }
        match first_rating.get(l) {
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
    Out {
        rule: rule.name(),
        two: 100.0 * review_days.values().filter(|d| distinct(d) >= 2).count() as f64
            / intro.max(1) as f64,
        three: 100.0 * review_days.values().filter(|d| distinct(d) >= 3).count() as f64
            / intro.max(1) as f64,
        intro,
        known: known.len(),
        coverage: 100.0 * coverage,
        compreh: 100.0 * compreh,
        med_rank: known.get(known.len() / 2).copied().unwrap_or(0),
        aband: review_days
            .iter()
            .filter(|(l, d)| {
                days - *d.iter().max().unwrap() > 30
                    && deck
                        .cards
                        .get(&((*l).clone(), Direction::Comprehension))
                        .map(|c| {
                            c.presentable_senses(3)
                                .iter()
                                .any(|(_, st)| retrievability(st, end) < DESIRED_RETENTION)
                        })
                        .unwrap_or(false)
            })
            .count(),
        hard: 100.0 * hb as f64 / hn.max(1) as f64,
        pass_return: 100.0 * pb as f64 / pn.max(1) as f64,
        pass_n: pn,
    }
}

#[test]
fn sv45_sweep_with_the_fitted_distribution() {
    let (days, tokens, per_day, vocab) = (90, 200, 20, 2000);
    let rules = [
        Rule::Urgency,
        Rule::Trust { h: 90.0, trust: 0.15 },
        Rule::Fitted { h: 14.0 },
        Rule::Fitted { h: 30.0 },
        Rule::FittedEff { h: 14.0, efficacy: 0.5 },
        Rule::FittedEff { h: 14.0, efficacy: 0.25 },
        Rule::FittedEff { h: 30.0, efficacy: 0.25 },
        Rule::FittedEff { h: 30.0, efficacy: 0.1 },
        Rule::FittedEff { h: 90.0, efficacy: 0.25 },
        Rule::FittedCorr { h: 30.0, efficacy: 0.25 },
        Rule::FittedCorr { h: 90.0, efficacy: 1.0 },
        Rule::FittedCorr { h: 90.0, efficacy: 0.25 },
    ];
    println!(
        "\n{:<28} {:>7} {:>7} {:>7} {:>7} {:>9} {:>9} {:>8} {:>6} {:>6}",
        "rule", "2+ days", "3+ days", "intro", "known", "coverage", "COMPREH", "med.rank", "aband",
        "hard"
    );
    println!("  (PASS-return is THE SV-45 metric: of words passed on their first review,");
    println!("   the share ever reviewed again on a later day. Production today: 6%.)");
    for rule in rules {
        let o = simulate(rule, days, tokens, per_day, vocab);
        println!(
            "{:<28} {:>6.0}% {:>6.0}% {:>7} {:>7} {:>8.1}% {:>8.1}% {:>8} {:>6} {:>5.0}%",
            o.rule, o.two, o.three, o.intro, o.known, o.coverage, o.compreh, o.med_rank, o.aband,
            o.hard
        );
        println!(
            "{:<28}   PASS-return {:.0}% (n={})",
            "", o.pass_return, o.pass_n
        );
    }
}
