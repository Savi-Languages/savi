use super::*;

#[test]
fn a_media_time_masquerading_as_a_timestamp_cannot_mark_a_word_known() {
    // The real incident, reproduced from the founder's data. The re-listen
    // player sent a line's MEDIA time (1711 ms = 1.7 s into the episode)
    // where wall-clock was expected, so 81 encounters landed in 1970. FSRS
    // then saw ~20,000 days to the next real encounter, drove R to zero,
    // and applied a colossal stability increase — `usar`, met a handful of
    // times, came out "holds 13 months" and permanently Known.
    let real = EPOCH + 400 * DAY_MS;
    let mut poison = TokenEncounter::new("es", "usar", None);
    poison.encounter_context = EncounterContext::Bare;
    poison.occurred_at_ms = 1711; // 1.7 s after the epoch

    let mut normal: Vec<TokenEncounter> = (0..7)
        .map(|i| {
            enc(
                "usar",
                EncounterContext::Bare,
                None,
                400 * DAY_MS + i * DAY_MS / 4,
            )
        })
        .collect();
    let clean = Deck::fold("es", &normal, &[], w(), identity);
    normal.insert(0, poison);
    let poisoned = Deck::fold("es", &normal, &[], w(), identity);

    let stability = |d: &Deck| {
        d.cards[&("usar".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .expect("a sense")
            .stability
    };
    // Identical: the corrupt row is discarded, not merely diluted.
    assert!(
        (stability(&poisoned) - stability(&clean)).abs() < 1e-9,
        "poisoned {} should equal clean {}",
        stability(&poisoned),
        stability(&clean),
    );
    // And seven passive encounters do not make a word Known.
    let _ = real;
    assert!(
        !known_lemmas(&poisoned, Direction::Comprehension).contains("usar"),
        "seven glances is not 21 days of stability",
    );
}

#[test]
fn plausible_instant_rejects_the_epoch_and_accepts_the_present() {
    assert!(!plausible_instant(0));
    assert!(!plausible_instant(1711)); // the founder's actual value
    assert!(!plausible_instant(34_791));
    assert!(plausible_instant(EARLIEST_PLAUSIBLE_MS));
    assert!(plausible_instant(1_785_050_000_000)); // mid-2026
}

#[test]
fn sense_key_normalization_merges_label_variants() {
    assert_eq!(normalize_sense_key(" To Carry "), "carry");
    assert_eq!(normalize_sense_key("carry"), "carry");
    assert_eq!(normalize_sense_key("The house"), "house");
    assert_eq!(normalize_sense_key("a while"), "while");
    // Only ONE leading article strips; real content survives.
    assert_eq!(normalize_sense_key("to the point"), "the point");
    // A bare article is not emptied out.
    assert_eq!(normalize_sense_key("the"), "the");
}

#[test]
fn fold_attributes_glossed_to_pair_and_bare_to_all() {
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
            Some("to wear"),
            2 * DAY_MS,
        ),
        enc("llevar", EncounterContext::Bare, None, 3 * DAY_MS),
    ];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let cards = &deck.cards[&("llevar".to_string(), Direction::Comprehension)];
    assert!(cards.senses.contains_key("carry"));
    assert!(cards.senses.contains_key("wear"));
    // Bare exposure counted on every existing pair.
    assert_eq!(cards.exposure["carry"], 2);
    assert_eq!(cards.exposure["wear"], 2);
    // Labels keep the raw display form.
    assert_eq!(cards.labels["carry"], "to carry");
}

#[test]
fn bare_only_lemma_uses_placeholder_then_seeds_first_real_sense() {
    let encounters = vec![
        enc("nube", EncounterContext::Bare, None, DAY_MS),
        enc("nube", EncounterContext::Bare, None, 2 * DAY_MS),
    ];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let cards = &deck.cards[&("nube".to_string(), Direction::Comprehension)];
    let senses = cards.presentable_senses(SENSE_CAP);
    assert_eq!(senses.len(), 1);
    assert_eq!(senses[0].0, UNKNOWN_SENSE);

    // A later glossed encounter creates the real pair seeded FROM the
    // placeholder (stability carried over, not reset to scratch).
    let mut with_gloss = encounters.clone();
    with_gloss.push(enc(
        "nube",
        EncounterContext::Glossed,
        Some("cloud"),
        3 * DAY_MS,
    ));
    let deck2 = Deck::fold("es", &with_gloss, &[], w(), identity);
    let cards2 = &deck2.cards[&("nube".to_string(), Direction::Comprehension)];
    let senses2 = cards2.presentable_senses(SENSE_CAP);
    assert_eq!(senses2.len(), 1);
    assert_eq!(senses2[0].0, "cloud");
    let placeholder_s = cards2.senses[UNKNOWN_SENSE].stability;
    assert!(
        senses2[0].1.stability >= placeholder_s,
        "seeded from placeholder + boost"
    );
}

#[test]
fn review_events_apply_full_updates_and_cross_direction() {
    let reviews =
        vec![rev("llevar", "to carry", Direction::Production, 3, DAY_MS)];
    let deck = Deck::fold("es", &[], &reviews, w(), identity);

    let prod = &deck.cards[&("llevar".to_string(), Direction::Production)];
    let prod_state = prod.senses["carry"];
    assert_eq!(prod_state.reviews, 1);
    assert_eq!(prod_state.stability, initial_stability(3));

    // Production review implicitly touched comprehension at w=1.0.
    let comp = &deck.cards[&("llevar".to_string(), Direction::Comprehension)];
    assert!(comp.senses.contains_key("carry"));
    assert_eq!(comp.senses["carry"].reviews, 0, "implicit, not graded");
}

#[test]
fn review_context_encounters_are_ignored_by_the_fold() {
    let encounters = vec![enc(
        "llevar",
        EncounterContext::ReviewComprehension,
        Some("to carry"),
        DAY_MS,
    )];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    assert!(deck.cards.is_empty(), "review encounters are exposure-only");
}

// ---- urgency & session ----------------------------------------------

#[test]
fn review_event_serde_matches_db_strings() {
    let r =
        ReviewEvent::new("es", "llevar", "to carry", Direction::Production, 3);
    let json = serde_json::to_string(&r).unwrap();
    assert!(json.contains(r#""direction":"production""#), "json: {json}");
    assert!(json.contains(r#""senseKey":"carry""#), "json: {json}");
    assert!(json.contains(r#""gloss":"to carry""#), "json: {json}");
    assert!(json.contains(r#""rating":3"#), "json: {json}");
    let back: ReviewEvent = serde_json::from_str(&json).unwrap();
    assert_eq!(back, r);
    for d in [Direction::Comprehension, Direction::Production] {
        assert_eq!(Direction::parse(d.as_str()), Some(d));
    }
}

// ---- SV-23: the exploration slice --------------------------------------
