use super::*;

#[test]
fn suspended_only_or_cardless_notes_aggregate_to_zero() {
    let n = note(1, "弊社", vec![10, 11]);
    let cards = [
        card(10, 1, 40, QUEUE_SUSPENDED),
        card(11, 1, 25, QUEUE_SUSPENDED),
    ];
    assert_eq!(note_interval_days(&n, &cards), 0);

    let cardless = note(2, "承認", Vec::new());
    assert_eq!(note_interval_days(&cardless, &cards), 0);
}

#[test]
fn aggregation_takes_max_over_non_suspended_and_ignores_unknown_cards() {
    // Suspended 100d card must NOT win; card 999 is missing from the
    // cardsInfo slice and is ignored.
    let n = note(1, "承認", vec![10, 11, 12, 999]);
    let cards = [
        card(10, 1, 100, QUEUE_SUSPENDED),
        card(11, 1, 8, 2),
        card(12, 1, 3, 1),
    ];
    assert_eq!(note_interval_days(&n, &cards), 8);
}

#[test]
fn negative_intervals_clamp_to_zero() {
    let n = note(1, "取り締まり", vec![10]);
    assert_eq!(note_interval_days(&n, &[card(10, 1, -600, 1)]), 0);

    let n2 = note(2, "承認", vec![10, 11]);
    assert_eq!(
        note_interval_days(&n2, &[card(10, 2, -600, 1), card(11, 2, 5, 2)]),
        5
    );
}

// ── build_seed_events ────────────────────────────────────────────────
