use super::*;

#[test]
fn measured_throughput_is_none_before_any_history() {
    // The UI needs to tell "you review 20/day" from "we had to guess 20".
    let deck = Deck::default();
    assert_eq!(deck.measured_throughput_per_day(100 * DAY_MS, 14), None);
    assert_eq!(deck.throughput_per_day(100 * DAY_MS, 14, 20.0), 20.0);
}

#[test]
fn throughput_defaults_then_tracks_history() {
    let deck = Deck::fold("es", &[], &[], w(), identity);
    assert_eq!(
        deck.throughput_per_day(EPOCH + 100 * DAY_MS, 14, 20.0),
        20.0
    );

    // Ten DISTINCT words over six spanned days.
    let reviews: Vec<ReviewEvent> = (0..10)
        .map(|i| {
            rev(
                &format!("w{i}"),
                "y",
                Direction::Comprehension,
                3,
                (95 + i / 2) * DAY_MS,
            )
        })
        .collect();
    let deck2 = Deck::fold("es", &[], &reviews, w(), identity);
    let tp = deck2.throughput_per_day(EPOCH + 100 * DAY_MS, 14, 20.0);
    assert!(
        (tp - 10.0 / 6.0).abs() < 1e-9,
        "10 words over 6 spanned days, got {tp}"
    );
}

#[test]
fn relearning_a_lapsed_word_does_not_inflate_throughput() {
    // Anki-style relearning re-shows a word you pressed Again on, so one
    // word can be graded several times in a sitting. Counting each grade
    // would make failing MORE improve your apparent pace — which then
    // shortens `t_alt` and reshuffles urgency. Throughput means distinct
    // words cleared per day.
    // NOTE: `rev()` rebases onto EPOCH itself — this offset must stay raw.
    let day = 95 * DAY_MS;
    let once = vec![rev("ir", "to go", Direction::Comprehension, 3, day)];
    let relearned = vec![
        rev("ir", "to go", Direction::Comprehension, 1, day),
        rev("ir", "to go", Direction::Comprehension, 1, day + 60_000),
        rev("ir", "to go", Direction::Comprehension, 3, day + 300_000),
    ];

    let a = Deck::fold("es", &[], &once, w(), identity)
        .measured_throughput_per_day(EPOCH + 95 * DAY_MS, 14)
        .expect("history exists");
    let b = Deck::fold("es", &[], &relearned, w(), identity)
        .measured_throughput_per_day(EPOCH + 95 * DAY_MS, 14)
        .expect("history exists");
    assert_eq!(a, b, "three grades of one word is still one word cleared");
}
