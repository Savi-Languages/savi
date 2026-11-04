//! SV-45: a thin watch history must not let show-specific junk — character
//! names, catchphrases, one-series jargon — pass as high-value vocabulary and
//! capture review slots.
//!
//! Blackbox through the production path. The learner watches ONE show for 90
//! days in which 10% of on-screen tokens are worth nothing outside it.

use std::collections::HashMap;

use savi_core::encounter::{EncounterContext, TokenEncounter};
use savi_core::review::{
    assemble_session, retrievability, Deck, DepthWeights, Direction,
    ReviewEvent, SessionScoring, SENSE_CAP,
};
use savi_core::wordvalue::{WordValue, DEFAULT_PRIOR_STRENGTH};

const DAY_MS: i64 = 86_400_000;
const START: i64 = 1_750_000_000_000;
const SHOW_WORDS: u64 = 20;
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

/// `lang` picks whether a frequency-list prior exists. "es" has one; "ja" does
/// not, which is the case the day-counting guard has to carry alone.
fn junk_share_of_slots(
    lang: &str,
    days: i64,
    tokens_per_day: usize,
    per_day: usize,
) -> f64 {
    let vocab = 2000usize;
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

    let mut rng = Rng(0xBEEF_0001);
    let mut encounters: Vec<TokenEncounter> = Vec::new();
    let mut reviews: Vec<ReviewEvent> = Vec::new();
    // lemma -> distinct days seen, the production evidence unit.
    let mut days_seen: HashMap<String, std::collections::HashSet<i64>> =
        HashMap::new();
    let (mut slots, mut junk_slots) = (0usize, 0usize);

    for day in 0..days {
        let watch_at = START + day * DAY_MS + 12 * 3_600_000;
        let review_at = START + day * DAY_MS + 20 * 3_600_000;
        for i in 0..tokens_per_day {
            let lemma = if rng.unit() < SHOW_SHARE {
                // Off any frequency list, and worthless outside this show.
                format!("Zqx{:03}", rng.next_u64() % SHOW_WORDS)
            } else {
                let u = rng.unit();
                let r = match cdf
                    .binary_search_by(|c| c.partial_cmp(&u).unwrap())
                {
                    Ok(i) => i,
                    Err(i) => i.min(vocab - 1),
                };
                // Real Spanish words carry the list's prior; index into it.
                savi_core::frequency::list_for("es")
                    .and_then(|l| l.lines().nth(r))
                    .unwrap_or("casa")
                    .trim()
                    .to_string()
            };
            days_seen.entry(lemma.clone()).or_default().insert(day);
            encounters.push(TokenEncounter {
                id: format!("e-{lemma}-{day}-{i}"),
                lang: lang.into(),
                surface: lemma.clone(),
                reading: None,
                pos: None,
                source: Some("watch:sim".into()),
                encounter_context: EncounterContext::Bare,
                gloss: None,
                hover_dwell_ms: None,
                occurred_at_ms: watch_at + i as i64 * 1000,
                created_at_ms: watch_at + i as i64 * 1000,
            });
        }

        let deck = Deck::fold(
            lang,
            &encounters,
            &reviews,
            DepthWeights::default(),
            |e| Some(e.surface.clone()),
        );
        // Distinct exposure DAYS, as the production path uses.
        let counts: HashMap<String, u64> = days_seen
            .iter()
            .map(|(l, d)| (l.clone(), d.len() as u64))
            .collect();
        let values =
            WordValue::from_counts(lang, counts, DEFAULT_PRIOR_STRENGTH);
        let scoring = SessionScoring::new(&values, tokens_per_day as f64);
        let throughput = deck.throughput_per_day(review_at, 14, 20.0);

        let session = assemble_session(
            &deck,
            Direction::Comprehension,
            per_day,
            review_at,
            throughput,
            day as u64,
            0.0,
            &scoring,
            |_| false,
        );
        for (i, card) in session.iter().enumerate() {
            slots += 1;
            if card.lemma.starts_with("Zqx") {
                junk_slots += 1;
            }
            let cards = deck
                .cards
                .get(&(card.lemma.clone(), Direction::Comprehension))
                .unwrap();
            let (_, st) = cards.presentable_senses(SENSE_CAP)[0];
            let rating = if rng.unit() < retrievability(st, review_at) {
                3
            } else {
                1
            };
            let mut r = ReviewEvent::new(
                lang,
                &card.lemma,
                "",
                Direction::Comprehension,
                rating,
            );
            r.id = format!("r-{}-{day}-{i}", card.lemma);
            r.occurred_at_ms = review_at + i as i64 * 20_000;
            r.created_at_ms = r.occurred_at_ms;
            reviews.push(r);
        }
    }
    100.0 * junk_slots as f64 / slots.max(1) as f64
}

#[test]
fn show_specific_junk_does_not_capture_review_slots() {
    // With a frequency list, the Dirichlet prior is the guard: a learner whose
    // whole history is one show is the n << m case, so they get the list, not
    // their own thin sample.
    let with_list = junk_share_of_slots("es", 90, 200, 20);
    println!("junk share of review slots, es (list prior): {with_list:.1}%");
    assert!(
        with_list <= 2.0,
        "show-specific junk took {with_list:.1}% of review slots despite a \
         frequency-list prior; the prior strength is too low to damp a thin \
         watch history"
    );
}

#[test]
fn a_language_without_a_frequency_list_still_resists_skew() {
    // An unshipped language has no list, so the prior is flat and carries no
    // information. Counting distinct exposure DAYS rather than raw occurrences
    // is the only guard left, and it has to be enough to keep the damage
    // bounded.
    let no_list = junk_share_of_slots("xx", 90, 200, 20);
    println!("junk share of review slots, xx (no list): {no_list:.1}%");
    assert!(
        no_list <= 8.0,
        "with no frequency list, show-specific junk took {no_list:.1}% of \
         review slots — day-counting alone is not holding the line"
    );
}
