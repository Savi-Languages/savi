use super::*;

#[test]
fn issue_example_fresh_hover_beats_old_reinforced() {
    // "hover-glossed yesterday" vs "seen two weeks ago, reinforced 4×".
    let now = 30 * DAY_MS;
    let fresh = PairState {
        stability: initial_stability(1),
        difficulty: initial_difficulty(3),
        anchor_ms: now - DAY_MS,
        reviews: 0,
    };
    let mut old = PairState {
        stability: 2.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    for i in 1..=4 {
        old.apply_review(3, i * 5 * DAY_MS);
    }
    let t_alt = now + 2 * DAY_MS;
    assert!(
        urgency(&fresh, now, t_alt) > urgency(&old, now, t_alt),
        "fresh weak word must be more urgent"
    );
}

#[test]
fn session_selects_the_top_ranked_and_respects_size() {
    let mut encounters = Vec::new();
    // 10 words hovered at staggered ages → distinct urgencies.
    for i in 0..10 {
        encounters.push(enc(
            &format!("palabra{i}"),
            EncounterContext::Glossed,
            Some(&format!("word{i}")),
            (i as i64 + 1) * DAY_MS,
        ));
    }
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    // EPOCH-relative: `enc` stamps `EPOCH + at`, so a bare `40 * DAY_MS`
    // puts "now" decades BEFORE the cards. `retrievability` clamps elapsed
    // at zero, so every card read as R = 1.0 — perfectly known, nothing
    // due. Harmless while selection ignored due-ness; the SV-45 due gate
    // turned it into an empty session.
    let now = EPOCH + 40 * DAY_MS;
    let session = session(
        &deck,
        Direction::Comprehension,
        5,
        now,
        20.0,
        42,
        0.0,
        |_| false,
    );
    assert_eq!(session.len(), 5);
    // All selected are comprehension cards with 1 sense each.
    for card in &session {
        assert_eq!(card.direction, Direction::Comprehension);
        assert_eq!(card.senses.len(), 1);
    }
    let session2 = super::session(
        &deck,
        Direction::Comprehension,
        5,
        now,
        20.0,
        42,
        0.0,
        |_| false,
    );
    assert_eq!(session, session2, "same seed ⇒ deterministic");
}

#[test]
fn exclusion_hook_filters_lemmas() {
    let encounters = vec![
        enc("Elena", EncounterContext::Bare, None, DAY_MS),
        enc("Elena", EncounterContext::Bare, None, 2 * DAY_MS),
        enc("nube", EncounterContext::Glossed, Some("cloud"), DAY_MS),
    ];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    assert!(is_probable_proper_noun(&deck, "elena"));
    assert!(!is_probable_proper_noun(&deck, "nube"));
    // EPOCH-relative, for the reason spelled out in
    // `session_selects_the_top_ranked_and_respects_size`.
    let session = session(
        &deck,
        Direction::Comprehension,
        10,
        EPOCH + 10 * DAY_MS,
        20.0,
        1,
        0.0,
        |l| is_probable_proper_noun(&deck, l),
    );
    assert!(session.iter().all(|c| c.lemma != "elena"));
    assert!(session.iter().any(|c| c.lemma == "nube"));
}

#[test]
fn sense_cap_keeps_top_three_by_exposure() {
    let mut encounters = Vec::new();
    for (i, g) in ["one", "two", "three", "four"].iter().enumerate() {
        for rep in 0..(4 - i) {
            encounters.push(enc(
                "banco",
                EncounterContext::Glossed,
                Some(g),
                (i as i64 * 10 + rep as i64 + 1) * DAY_MS,
            ));
        }
    }
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let cards = &deck.cards[&("banco".to_string(), Direction::Comprehension)];
    let senses = cards.presentable_senses(SENSE_CAP);
    assert_eq!(senses.len(), 3);
    assert!(
        senses.iter().all(|(k, _)| *k != "four"),
        "lowest-exposure sense dropped"
    );
}

// ---- proficiency, throughput, histogram ------------------------------
