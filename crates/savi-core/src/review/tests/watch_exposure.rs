use super::*;

#[test]
fn watch_exposure_seeds_unknown_lemmas_in_both_directions() {
    let mut deck = Deck::default();
    apply_watch_exposure(&mut deck, "nube", EPOCH, &w());
    for dir in [Direction::Comprehension, Direction::Production] {
        let cards = deck
            .cards
            .get(&("nube".to_string(), dir))
            .expect("card seeded");
        assert!(cards.senses.contains_key(UNKNOWN_SENSE));
        assert_eq!(cards.exposure.get(UNKNOWN_SENSE), Some(&1));
    }
}

#[test]
fn watch_exposure_matches_the_folds_bare_path() {
    // A deck built by fold from one bare encounter and one produced by
    // apply_watch_exposure must agree exactly — same seeding, same update
    // rule — or the simulation drifts from what real watching would do.
    let encounters = vec![enc("nube", EncounterContext::Bare, None, DAY_MS)];
    let folded = Deck::fold("es", &encounters, &[], w(), identity);
    let mut manual = Deck::default();
    apply_watch_exposure(&mut manual, "nube", EPOCH + DAY_MS, &w());
    for dir in [Direction::Comprehension, Direction::Production] {
        let f = folded.cards[&("nube".to_string(), dir)].senses[UNKNOWN_SENSE];
        let m = manual.cards[&("nube".to_string(), dir)].senses[UNKNOWN_SENSE];
        assert_eq!(f, m, "direction {dir:?}");
    }
}

#[test]
fn watch_exposure_same_instant_repeats_do_not_stack() {
    let mut deck = Deck::default();
    let at = EPOCH + DAY_MS;
    apply_watch_exposure(&mut deck, "nube", at, &w());
    let s0 = deck.cards[&("nube".to_string(), Direction::Comprehension)].senses
        [UNKNOWN_SENSE];
    apply_watch_exposure(&mut deck, "nube", at, &w());
    let s1 = deck.cards[&("nube".to_string(), Direction::Comprehension)].senses
        [UNKNOWN_SENSE];
    assert_eq!(s0, s1, "same-instant bare repeat must be a no-op on state");
}

#[test]
fn recall_probability_matches_proficiency_map() {
    let encounters = vec![
        enc("nube", EncounterContext::Glossed, Some("cloud"), DAY_MS),
        enc("nube", EncounterContext::Bare, None, 2 * DAY_MS),
        enc("sol", EncounterContext::Bare, None, DAY_MS),
    ];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let now = EPOCH + 5 * DAY_MS;
    let map = proficiency_map(&deck, now);
    for lemma in ["nube", "sol"] {
        let got = recall_probability(&deck, lemma, now);
        assert!(
            (got - map[lemma]).abs() < 1e-12,
            "{lemma}: {got} vs {}",
            map[lemma]
        );
    }
    assert_eq!(recall_probability(&deck, "nunca_vista", now), 0.0);
}

// ---- wire format ------------------------------------------------------
