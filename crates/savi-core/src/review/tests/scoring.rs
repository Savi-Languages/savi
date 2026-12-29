use super::*;

/// SV-48: `table` must build entry `k` from entry `k−1` with ONE more
/// effect, at the fixed cadence `H·k/(K_MAX+1)`. The scheme this replaced
/// re-spread `k` occurrences at `H·j/(k+1)` for every `k` — `O(K²)`, which
/// cost a show simulation 9× its runtime and pushed it past Firebase's 60s
/// proxy cap. Pin the placement here so a revert fails in this test rather
/// than as a 502 in the founder's browser.
#[test]
fn passive_occurrences_land_on_a_fixed_cadence() {
    let values = crate::wordvalue::WordValue::from_counts(
        "es",
        Default::default(),
        crate::wordvalue::DEFAULT_PRIOR_STRENGTH,
    );
    let scoring = SessionScoring::new(&values, 1_000.0);
    let now = 1_700_000_000_000i64;
    let scorer = GainScorer::new(now, &scoring);
    // Keep both powf calls at runtime. On Windows GNU, folding the
    // reference value at compile time changes the last bit at k = 0.
    let state = PairState {
        stability: std::hint::black_box(5.0),
        difficulty: 5.0,
        anchor_ms: now - 3 * DAY_MS,
        reviews: 2,
    };

    let got = scorer.table(&state);
    assert_eq!(got.len(), PASSIVE_K_MAX + 1);

    // Rebuild independently at the fixed cadence.
    let horizon_ms = (scoring.horizon_days * DAY_MS as f64) as i64;
    let at_h = now + horizon_ms;
    let effect = ImplicitEffect::Reinforce {
        weight: scorer.passive_weights.bare_read,
        full_anchor_reset: false,
        difficulty_step: 0.0,
        scale_by_retrievability: true,
    };
    let mut s = state;
    let mut want = vec![retrievability(&state, at_h)];
    for k in 1..=PASSIVE_K_MAX {
        s.apply_effect(
            effect,
            now + horizon_ms * k as i64 / (PASSIVE_K_MAX as i64 + 1),
        );
        want.push(retrievability(&s, at_h));
    }
    assert_eq!(
        got, want,
        "each entry must extend the previous by one occurrence"
    );

    // The property that distinguishes the two schemes: entry 1's
    // occurrence sits EARLY in the horizon, not at its midpoint, so it has
    // longer to decay before the horizon than the old placement did.
    let mut mid = state;
    mid.apply_effect(effect, now + horizon_ms / 2);
    assert!(
        got[1] < retrievability(&mid, at_h),
        "k=1 must sit at H/{}, not the old H/2 midpoint",
        PASSIVE_K_MAX + 1
    );
}

#[test]
fn a_card_scores_the_same_alone_as_it_does_in_a_crowd() {
    // Regression. An earlier draft memoised the horizon table on a
    // QUANTISED card key, so cards of a similar shape shared whichever
    // table the first of them happened to populate — and "first" meant
    // `HashMap` iteration order. Scores silently depended on which other
    // cards were in the deck, which breaks the determinism this module
    // documents and the day-stable sessions the cloud builds on it.
    //
    // Pinned as a property rather than as a golden value: a card's gain
    // must be a function of that card and its word value, nothing else.
    let mut encounters = Vec::new();
    for i in 0..40 {
        encounters.push(enc(
            &format!("palabra{i}"),
            EncounterContext::Glossed,
            Some(&format!("word{i}")),
            (i as i64 + 1) * DAY_MS,
        ));
    }
    let full = Deck::fold("es", &encounters, &[], w(), identity);
    let now = EPOCH + 60 * DAY_MS;
    let crowd = session(
        &full,
        Direction::Comprehension,
        usize::MAX,
        now,
        20.0,
        7,
        0.0,
        |_| false,
    );
    assert_eq!(crowd.len(), 40);

    for card in &crowd {
        // The same card, folded on its own.
        let i: usize =
            card.lemma.trim_start_matches("palabra").parse().unwrap();
        let alone = Deck::fold("es", &encounters[i..=i], &[], w(), identity);
        let solo = session(
            &alone,
            Direction::Comprehension,
            usize::MAX,
            now,
            20.0,
            7,
            0.0,
            |_| false,
        );
        assert_eq!(solo.len(), 1);
        // Word value legitimately depends on the whole corpus, so compare
        // the retention half at a rate both sides agree on.
        let scoring_values = values_for(&full);
        let sc = SessionScoring::new(&scoring_values, 200.0);
        let scorer = GainScorer::new(now, &sc);
        let a = scorer.gain(
            &full.cards[&(card.lemma.clone(), Direction::Comprehension)]
                .presentable_senses(SENSE_CAP)[0]
                .1,
            1.0,
        );
        let b = scorer.gain(
            &alone.cards[&(card.lemma.clone(), Direction::Comprehension)]
                .presentable_senses(SENSE_CAP)[0]
                .1,
            1.0,
        );
        assert!(
            (a - b).abs() < 1e-15,
            "{} scored {a} in a deck of 40 and {b} alone",
            card.lemma
        );
    }
}
