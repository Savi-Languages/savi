use super::*;

#[test]
fn initial_states_match_weights() {
    for g in 1..=4u8 {
        assert_eq!(initial_stability(g), FSRS_WEIGHTS[(g - 1) as usize]);
    }
    // D0 is linear in the grade, harder for Again than Easy.
    assert!(initial_difficulty(1) > initial_difficulty(3));
    assert!(initial_difficulty(3) > initial_difficulty(4));
    assert!((initial_difficulty(3) - FSRS_WEIGHTS[4]).abs() < 1e-9);
}

#[test]
fn retrievability_is_090_at_stability_days() {
    let s = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let r = retrievability(&s, 10 * DAY_MS);
    assert!((r - 0.9).abs() < 1e-6, "R(S) should be 0.9, got {r}");
    assert!(retrievability(&s, 0) > 0.999);
    assert!(retrievability(&s, 100 * DAY_MS) < 0.7);
}

#[test]
fn success_grows_stability_lapse_shrinks_it() {
    let mut good = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    good.apply_review(3, 10 * DAY_MS);
    assert!(good.stability > 10.0);

    let mut again = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    again.apply_review(1, 10 * DAY_MS);
    assert!(again.stability < 10.0);
    assert!(again.difficulty > 5.0, "Again raises difficulty");

    let mut hard = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    hard.apply_review(2, 10 * DAY_MS);
    let mut easy = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    easy.apply_review(4, 10 * DAY_MS);
    assert!(hard.stability < good.stability);
    assert!(good.stability < easy.stability);
}

#[test]
fn spacing_effect_is_built_in() {
    // Reviewing when R ≈ 1 (just seen) gains almost nothing; reviewing
    // when R is low gains a lot.
    let s = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let sinc_fresh =
        stability_increase(10.0, 5.0, retrievability(&s, 3_600_000), 3);
    let sinc_late =
        stability_increase(10.0, 5.0, retrievability(&s, 30 * DAY_MS), 3);
    assert!(sinc_fresh < 1.05, "fresh SInc ~1, got {sinc_fresh}");
    assert!(
        sinc_late > sinc_fresh + 0.5,
        "late review must gain much more"
    );
}

// ---- implicit (confidence-weighted) updates -------------------------

#[test]
fn due_at_ms_is_the_ninety_percent_retention_instant() {
    let mut state =
        PairState::seeded_at(1_000 * DAY_MS, w().passive_seed_stability);
    state.stability = 7.0;
    let due = due_at_ms(&state);
    // Round-trip through the forward curve: at `due`, retrievability must
    // be the desired-retention line the backlog is defined by.
    assert!(
        (retrievability(&state, due) - DESIRED_RETENTION).abs() < 1e-6,
        "R(due) = {} should be {DESIRED_RETENTION}",
        retrievability(&state, due)
    );
    // …and it must be in the future of the anchor, scaling with stability.
    assert!(due > state.anchor_ms);
    let mut stronger = state;
    stronger.stability = 30.0;
    assert!(
        due_at_ms(&stronger) > due,
        "a more stable card is due later"
    );
}

#[test]
fn a_same_session_repeat_barely_moves_stability() {
    // Why storing the repeat is safe. FSRS-4.5's stability_increase carries
    // an `exp(w10·(1−r)) − 1` factor, and minutes after a review r ≈
    // 0.9996, so that factor is ~0 and SInc ≈ 1. NOT exactly 1 — r is not
    // exactly 1 and the difficulty update feeds back in — so three extra
    // grades move stability by about a third of a percent. Small enough
    // that a relearning loop cannot inflate memory strength, but worth
    // pinning as a bound rather than claiming a zero the maths does not
    // deliver.
    let day = 95 * DAY_MS;
    let base = vec![rev("ir", "to go", Direction::Comprehension, 3, day)];
    let mut repeated = base.clone();
    for i in 1..=3 {
        repeated.push(rev(
            "ir",
            "to go",
            Direction::Comprehension,
            3,
            day + i * 120_000,
        ));
    }

    let stability_of = |reviews: &[ReviewEvent]| {
        let deck = Deck::fold("es", &[], reviews, w(), identity);
        deck.cards[&("ir".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .expect("a sense")
            .stability
    };
    let one = stability_of(&base);
    let many = stability_of(&repeated);
    let drift = (many - one).abs() / one;
    assert!(
        drift < 0.01,
        "three extra same-session grades moved stability {one} → {many} \
             ({:.2}%)",
        drift * 100.0
    );
}

#[test]
fn expected_review_first_grade_blends_the_initial_states() {
    // Encounter-seeded card (reviews == 0): a real first review REPLACES
    // the seeded guess with the grade's initial state, so the expected
    // version must blend the Good and Again initial states by r — not run
    // the seasoned-card update.
    let at = EPOCH + 10 * DAY_MS;
    let mut s = PairState::seeded_at(EPOCH, w().passive_seed_stability);
    let r = retrievability(&s, at);
    apply_expected_review(&mut s, at);
    let want_s = r * initial_stability(3) + (1.0 - r) * initial_stability(1);
    let want_d = r * initial_difficulty(3) + (1.0 - r) * initial_difficulty(1);
    assert!((s.stability - want_s).abs() < 1e-9, "got {}", s.stability);
    assert!((s.difficulty - want_d).abs() < 1e-9, "got {}", s.difficulty);
    assert_eq!(s.anchor_ms, at);
    assert_eq!(s.reviews, 1);
}

#[test]
fn expected_review_sits_between_again_and_good_outcomes() {
    let at = EPOCH + 30 * DAY_MS;
    let base = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: EPOCH,
        reviews: 2,
    };
    let mut expected = base;
    apply_expected_review(&mut expected, at);
    let mut good = base;
    good.apply_review(3, at);
    let mut again = base;
    again.apply_review(1, at);
    assert!(
        expected.stability > again.stability,
        "{} vs {}",
        expected.stability,
        again.stability
    );
    assert!(
        expected.stability < good.stability,
        "{} vs {}",
        expected.stability,
        good.stability
    );
    // Again pushes difficulty up, Good reverts it slightly down; the
    // expectation lands strictly between.
    assert!(expected.difficulty > good.difficulty);
    assert!(expected.difficulty < again.difficulty);
    assert_eq!(expected.anchor_ms, at);
    assert_eq!(expected.reviews, 3);
}
