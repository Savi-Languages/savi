use super::*;

#[test]
fn known_lemmas_uses_the_weakest_sense_not_the_mean() {
    // A word whose senses AVERAGE above any bar can still have one sense
    // that is nowhere near learned. Known has to be a floor, or the
    // coverage chart claims vocabulary the user does not have.
    let mut deck = Deck::default();
    let key = (String::from("llevar"), Direction::Comprehension);
    let cards = deck.cards.entry(key).or_default();
    let now = 100 * DAY_MS;
    // One sense rock solid, one barely started.
    cards.senses.insert(
        "carry".into(),
        PairState {
            stability: 400.0,
            difficulty: 5.0,
            anchor_ms: now - DAY_MS,
            reviews: 3,
        },
    );
    cards.senses.insert(
        "wear".into(),
        PairState {
            stability: 0.4,
            difficulty: 8.0,
            anchor_ms: now - 30 * DAY_MS,
            reviews: 1,
        },
    );
    cards.labels.insert("carry".into(), "to carry".into());
    cards.labels.insert("wear".into(), "to wear".into());

    let mean = proficiency_map(&deck, now)["llevar"];
    assert!(mean > 0.4, "the strong sense drags the mean up: {mean}");
    assert!(
        !known_lemmas(&deck, Direction::Comprehension).contains("llevar"),
        "a word with an unlearned sense is not known"
    );
}

/// Exposures of one kind at a fixed spacing until the word matures, or
/// `None` if it never does within `cap`.
fn exposures_to_maturity(
    ctx: EncounterContext,
    gloss: Option<&str>,
    spacing_days: i64,
    cap: i64,
) -> Option<i64> {
    let mut encounters = Vec::new();
    for i in 0..cap {
        encounters.push(enc(
            "palabra",
            ctx,
            gloss,
            (i + 1) * spacing_days * DAY_MS,
        ));
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        if known_lemmas(&deck, Direction::Comprehension).contains("palabra") {
            return Some(i + 1);
        }
    }
    None
}

#[test]
fn passive_exposure_reaches_maturity_slowly() {
    // Founder's challenge to an earlier version of the UI copy, which
    // claimed passive exposure could never reach "known": in reality you
    // do eventually learn a word you keep hearing, and `apply_implicit`
    // models that — it multiplies stability by `1 + weight·(sinc − 1)`, so
    // fractional credit still compounds. The claim was wrong and the copy
    // was fixed; this pins the actual behaviour so it can't drift back.
    let weekly =
        exposures_to_maturity(EncounterContext::Glossed, Some("g"), 7, 400)
            .expect("glossed exposure must eventually mature a word");
    assert!(
        (10..=25).contains(&weekly),
        "≈14 weekly glossed encounters should mature a word, got {weekly}"
    );

    // Bare exposure is now FASTER than glossed — ~8 weekly encounters
    // against ~14. That reversal is the point of scaling bare by
    // retrievability: once a word is holding at all, meeting it unaided
    // and carrying on is a successful retrieval, and retrieval beats being
    // shown the answer. Under the old flat 0.05 this was backwards, and
    // this assertion used to encode the backwards version.
    let bare = exposures_to_maturity(EncounterContext::Bare, None, 7, 400)
        .expect("bare exposure must mature a word");
    assert!(
        bare < weekly,
        "unaided repetition ({bare}) should now beat aided ({weekly})"
    );
}

#[test]
fn spacing_beats_volume_for_passive_exposure() {
    // The spacing effect, which is the single most-replicated finding the
    // product is built on. FSRS gets it for free: stability gains are
    // largest when retrievability is LOW at review time, so the same
    // encounters spread out are worth far more than the same encounters
    // crammed together. If this ever inverts, the scheduler has a bug.
    let daily =
        exposures_to_maturity(EncounterContext::Glossed, Some("g"), 1, 400)
            .expect("daily exposure matures eventually");
    let weekly =
        exposures_to_maturity(EncounterContext::Glossed, Some("g"), 7, 400)
            .expect("weekly exposure matures eventually");
    assert!(
        weekly * 3 < daily,
        "spaced exposure must be dramatically cheaper: {weekly} weekly vs \
             {daily} daily"
    );
}

#[test]
fn repeated_hover_lookups_make_a_word_harder() {
    // Why hover-glossed can be SLOWER to mature than plain glossed despite
    // carrying twice the weight: each hover is evidence of failed recall
    // and applies a fraction of the Again difficulty step, and stability
    // gains shrink as difficulty rises. Needing to look a word up over and
    // over is exactly what "this item is hard for me" means.
    let mut encounters = Vec::new();
    for i in 0..20i64 {
        encounters.push(enc(
            "palabra",
            EncounterContext::HoverGlossed,
            Some("g"),
            (i + 1) * DAY_MS,
        ));
    }
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let cards = &deck.cards[&("palabra".to_string(), Direction::Comprehension)];
    let hovered = cards.senses.values().next().expect("a sense").difficulty;

    let mut plain = Vec::new();
    for i in 0..20i64 {
        plain.push(enc(
            "palabra",
            EncounterContext::Glossed,
            Some("g"),
            (i + 1) * DAY_MS,
        ));
    }
    let deck = Deck::fold("es", &plain, &[], w(), identity);
    let cards = &deck.cards[&("palabra".to_string(), Direction::Comprehension)];
    let shown = cards.senses.values().next().expect("a sense").difficulty;

    assert!(
        hovered > shown,
        "hovering ({hovered:.2}) must raise difficulty \
         above passive ({shown:.2})"
    );
}

#[test]
fn known_lemmas_is_ankis_maturity_line() {
    // Known must mean the same thing however a word got there: an imported
    // Anki card counts as known at MATURE_INTERVAL_DAYS (21), so a word
    // earned here must too. Under FSRS-4.5 at 0.9 retention the interval
    // IS the stability, which is what makes the two comparable at all.
    assert_eq!(
        MATURE_STABILITY_DAYS,
        crate::vocab::MATURE_INTERVAL_DAYS as f64
    );

    let mut deck = Deck::default();
    let mut put = |lemma: &str, stability: f64| {
        let cards = deck
            .cards
            .entry((lemma.to_string(), Direction::Comprehension))
            .or_default();
        cards.senses.insert(
            "gloss".into(),
            PairState {
                stability,
                difficulty: 5.0,
                anchor_ms: 0,
                reviews: 2,
            },
        );
        cards.labels.insert("gloss".into(), "gloss".into());
    };
    put("justo_bajo", MATURE_STABILITY_DAYS - 0.01);
    put("justo", MATURE_STABILITY_DAYS);
    put("maduro", 90.0);

    let known = known_lemmas(&deck, Direction::Comprehension);
    assert!(!known.contains("justo_bajo"), "below the line is not known");
    assert!(
        known.contains("justo"),
        "the line itself counts, as in Anki"
    );
    assert!(known.contains("maduro"));
}

#[test]
fn a_word_met_once_is_not_known_however_recently() {
    // The reason this is stability and not retrievability. A single
    // passive exposure leaves retrievability at ~1.0 for a while, so the
    // old predicate called a word met five minutes ago "known" and then
    // un-called it the next day. Stability is the durable question.
    let now = 100 * DAY_MS;
    let encounters = vec![enc(
        "efimero",
        EncounterContext::Glossed,
        Some("ephemeral"),
        now,
    )];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);

    let cards = &deck.cards[&("efimero".to_string(), Direction::Comprehension)];
    let state = cards.presentable_senses(SENSE_CAP)[0].1;
    assert!(
        retrievability(state, now) > DESIRED_RETENTION,
        "a just-met word IS momentarily retrievable — that was the trap"
    );
    assert!(
        !known_lemmas(&deck, Direction::Comprehension).contains("efimero"),
        "…but one exposure is not three weeks of stability"
    );
}

#[test]
fn known_lemmas_does_not_decay_with_the_passage_of_time_alone() {
    // Complement of the above: maturity, once earned, is not lost merely
    // by not showing up. (Lapses still reduce stability — that is the
    // path back out, and it requires evidence.)
    let mut deck = Deck::default();
    let cards = deck
        .cards
        .entry((String::from("gato"), Direction::Comprehension))
        .or_default();
    cards.senses.insert(
        "cat".into(),
        PairState {
            stability: 200.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 2,
        },
    );
    cards.labels.insert("cat".into(), "cat".into());

    // The predicate takes no `now` at all — which is the point, and is why
    // this property is structural rather than a range check.
    assert!(known_lemmas(&deck, Direction::Comprehension).contains("gato"));
}

#[test]
fn proficiency_is_exposure_weighted_and_bounded() {
    let encounters = vec![
        enc(
            "llevar",
            EncounterContext::Glossed,
            Some("to carry"),
            DAY_MS,
        ),
        enc(
            "llevar",
            EncounterContext::Glossed,
            Some("to carry"),
            2 * DAY_MS,
        ),
        enc(
            "llevar",
            EncounterContext::Glossed,
            Some("to wear"),
            2 * DAY_MS,
        ),
    ];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let prof = proficiency_map(&deck, EPOCH + 3 * DAY_MS);
    let p = prof["llevar"];
    assert!(p > 0.0 && p <= 1.0);

    // Dominant strong sense outweighs a rare weak one: rate "carry"
    // repeatedly Good, then check proficiency sits nearer carry's R.
    let reviews = vec![
        rev(
            "llevar",
            "to carry",
            Direction::Comprehension,
            3,
            3 * DAY_MS,
        ),
        rev(
            "llevar",
            "to carry",
            Direction::Comprehension,
            3,
            10 * DAY_MS,
        ),
    ];
    let deck2 = Deck::fold("es", &encounters, &reviews, w(), identity);
    let now = EPOCH + 12 * DAY_MS;
    let cards = &deck2.cards[&("llevar".to_string(), Direction::Comprehension)];
    let r_carry = retrievability(&cards.senses["carry"], now);
    let r_wear = retrievability(&cards.senses["wear"], now);
    let p2 = proficiency_map(&deck2, now)["llevar"];
    assert!(r_carry > r_wear);
    assert!(
        p2 > (r_carry + r_wear) / 2.0,
        "weighting leans toward the dominant sense"
    );
}
