use super::*;

#[test]
fn the_exploration_slice_is_about_a_tenth_of_the_session() {
    let now = EPOCH + 60 * DAY_MS;
    let deck = deck_of(400, now);
    let session = session(
        &deck,
        Direction::Comprehension,
        20,
        now,
        20.0,
        7,
        0.10,
        |_| false,
    );

    assert_eq!(session.len(), 20);
    let explored = session.iter().filter(|c| c.exploration).count();
    assert_eq!(explored, 2, "10% of 20");
    assert!(session.iter().take(18).all(|c| !c.exploration));
}

#[test]
fn exploration_picks_are_not_the_urgent_ones() {
    // The whole point: these must be words urgency ranking would NOT have
    // surfaced. If the slice merely re-drew from the top of the ranking it
    // would carry the same selection bias it exists to remove.
    let now = EPOCH + 60 * DAY_MS;
    let deck = deck_of(400, now);
    let ranked = session(
        &deck,
        Direction::Comprehension,
        400,
        now,
        20.0,
        7,
        0.0,
        |_| false,
    );
    let top: std::collections::HashSet<&str> =
        ranked.iter().take(18).map(|c| c.lemma.as_str()).collect();

    let session = session(
        &deck,
        Direction::Comprehension,
        20,
        now,
        20.0,
        7,
        0.10,
        |_| false,
    );
    let picks: Vec<&SessionCard> =
        session.iter().filter(|c| c.exploration).collect();
    assert!(!picks.is_empty());
    assert!(
        picks.iter().all(|c| !top.contains(c.lemma.as_str())),
        "exploration drew from the urgency head: {:?}",
        picks.iter().map(|c| &c.lemma).collect::<Vec<_>>()
    );
}

#[test]
fn the_flag_on_a_card_matches_the_membership_rule() {
    // Selection and the flag must not drift: the flag is what gets
    // recorded on the rating, so if it disagreed with which cards were
    // actually withheld from urgency, the stored provenance would be a
    // lie about how the card was chosen.
    let now = EPOCH + 60 * DAY_MS;
    let deck = deck_of(400, now);
    let session = session(
        &deck,
        Direction::Comprehension,
        20,
        now,
        20.0,
        7,
        0.10,
        |_| false,
    );

    for card in &session {
        assert_eq!(
            card.exploration,
            is_exploration_pick(7, &card.lemma, 0.10),
            "{} disagrees with the recomputed membership",
            card.lemma
        );
    }
}

#[test]
fn the_exploration_hash_is_stable_and_roughly_uniform() {
    // Pinned literals so a change to the hash is deliberate rather than
    // accidental. Provenance is stored now, so editing it no longer
    // corrupts history — but it would still silently change who gets
    // sampled, which is worth a failing test rather than a surprise.
    assert!(is_exploration_pick(7, "w0", 0.10));
    assert!(is_exploration_pick(7, "w14", 0.10));
    assert!(!is_exploration_pick(7, "w1", 0.10));
    assert!(!is_exploration_pick(0, "casa", 0.10));

    let hits = (0..10_000)
        .filter(|i| is_exploration_pick(99, &format!("w{i}"), 0.10))
        .count();
    assert!(
        (900..1_100).contains(&hits),
        "expected ~1000 of 10000, got {hits}"
    );

    // Different days (the seed carries the epoch-day) re-partition.
    let a: Vec<bool> = (0..200)
        .map(|i| is_exploration_pick(1, &format!("w{i}"), 0.1))
        .collect();
    let b: Vec<bool> = (0..200)
        .map(|i| is_exploration_pick(2, &format!("w{i}"), 0.1))
        .collect();
    assert_ne!(a, b);
}

#[test]
fn a_zero_share_reproduces_pure_urgency_selection() {
    // The simulation and the urgency histogram pass 0.0 and must be
    // completely unaffected by this feature.
    let now = EPOCH + 60 * DAY_MS;
    let deck = deck_of(200, now);
    let session = session(
        &deck,
        Direction::Comprehension,
        20,
        now,
        20.0,
        3,
        0.0,
        |_| false,
    );
    assert_eq!(session.len(), 20);
    assert!(session.iter().all(|c| !c.exploration));
    // Ranking is monotone in urgency (the vicinity shuffle only reorders
    // within ±5% of the cutoff, which cannot reach the head).
    assert!(session[0].urgency >= session[19].urgency);
}

// ---- SV-23: the bare split + the training seam -------------------------
