use super::*;

#[test]
fn a_held_hover_lowers_stability_where_a_flick_still_raises_it() {
    let base = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 10 * DAY_MS;

    let mut held = base;
    held.apply_hover_lapse(w().hover_lapse, at);

    let mut flick = base;
    flick.apply_implicit(
        w().hover_glossed,
        true,
        w().hover_difficulty_step,
        at,
        false,
    );

    assert!(
        held.stability < base.stability,
        "a held hover must LOWER stability: {}",
        held.stability
    );
    assert!(
        flick.stability > base.stability,
        "today's path still raises it: {}",
        flick.stability
    );
}

#[test]
fn hover_lapse_scales_between_no_change_and_a_full_again() {
    let base = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 10 * DAY_MS;
    let full = lapse_stability(
        base.stability,
        base.difficulty,
        retrievability(&base, at),
    );

    let mut none = base;
    none.apply_hover_lapse(0.0, at);
    assert!(
        (none.stability - base.stability).abs() < 1e-9,
        "lambda 0 leaves stability alone"
    );

    let mut all = base;
    all.apply_hover_lapse(1.0, at);
    assert!(
        (all.stability - full).abs() < 1e-9,
        "lambda 1 IS the Again lapse"
    );

    let mut half = base;
    half.apply_hover_lapse(0.5, at);
    assert!(
        (half.stability - (base.stability + 0.5 * (full - base.stability)))
            .abs()
            < 1e-9
    );
}

#[test]
fn hover_lapse_raises_difficulty_by_lambda_of_the_again_step() {
    let base = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let mut card = base;
    card.apply_hover_lapse(0.6, 10 * DAY_MS);
    assert!(
        (card.difficulty - (5.0 + 0.6 * 2.0 * FSRS_WEIGHTS[6])).abs() < 1e-9
    );
}

#[test]
fn hover_lapse_resets_the_anchor_but_is_not_a_graded_review() {
    let base = PairState {
        stability: 10.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 10 * DAY_MS;
    let mut card = base;
    card.apply_hover_lapse(w().hover_lapse, at);
    assert_eq!(card.anchor_ms, at, "the meaning WAS shown — full reset");
    assert_eq!(
        card.reviews, base.reviews,
        "an encounter never counts as a graded review"
    );
}

#[test]
fn only_a_hover_held_past_the_threshold_lapses() {
    let stability_after = |dwell_ms: Option<i64>| {
        let encounters = vec![
            enc("palabra", EncounterContext::Glossed, Some("word"), 0),
            hover_enc("palabra", Some("word"), dwell_ms, 30 * DAY_MS),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        deck.cards[&("palabra".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .expect("a sense")
            .stability
    };

    let held = stability_after(Some(HOVER_LAPSE_MIN_DWELL_MS));
    let flick = stability_after(Some(HOVER_LAPSE_MIN_DWELL_MS - 1));
    let history = stability_after(None);

    assert!(
        held < flick,
        "a held hover ({held:.3}) must land below a flick ({flick:.3})"
    );
    assert!(
        (flick - history).abs() < 1e-9,
        "a sub-threshold hover and dwell-less history must be treated \
             identically: {flick} vs {history}"
    );
}

#[test]
fn a_tap_in_a_scene_lapses_without_a_dwell() {
    // A tap has no accidental variant, so there is nothing for a dwell
    // threshold to decide. Requiring one would mean either dropping the
    // clearest failure signal in the log or having the client invent a
    // measurement it never took.
    let stability_after = |source: Option<&str>| {
        let mut tap = hover_enc("palabra", Some("word"), None, 30 * DAY_MS);
        tap.source = source.map(str::to_string);
        let encounters = vec![
            enc("palabra", EncounterContext::Glossed, Some("word"), 0),
            tap,
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        deck.cards[&("palabra".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .expect("a sense")
            .stability
    };

    let tapped = stability_after(Some("chat:read:scene-1"));
    let hovered = stability_after(Some("episode:e1"));
    assert!(
        tapped < hovered,
        "a scene tap ({tapped:.3}) must lapse where a dwell-less hover \
             ({hovered:.3}) does not"
    );
}

#[test]
fn a_word_lapses_once_per_scene_however_often_it_is_tapped() {
    // The review's simulation: S=20d, tapped in five lines over two and a
    // half minutes. Uncapped, that ended at S≈1d with D pinned at 10 — a
    // scene repeats its register words across lines by design.
    let tap = |scene: &str, at: i64| {
        let mut e = hover_enc("palabra", Some("word"), None, at);
        e.source = Some(format!("chat:read:{scene}"));
        e
    };
    let state = |taps: Vec<TokenEncounter>| {
        let mut encounters =
            vec![enc("palabra", EncounterContext::Glossed, Some("word"), 0)];
        encounters.extend(taps);
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let s = deck.cards[&("palabra".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .expect("a sense")
            .clone();
        (s.stability, s.difficulty)
    };
    let t0 = 30 * DAY_MS;
    let once = state(vec![tap("s1", t0)]);
    let five = state((0..5).map(|i| tap("s1", t0 + i * 30_000)).collect());
    assert_eq!(once, five, "the same scene's taps stack once");

    // A different scene is a different failure, and counts.
    let two_scenes = state(vec![tap("s1", t0), tap("s2", t0 + DAY_MS)]);
    assert_ne!(two_scenes, once);

    // And the cap is in the deck, so a fold resumed mid-log agrees.
    let first = vec![
        enc("palabra", EncounterContext::Glossed, Some("word"), 0),
        tap("s1", t0),
    ];
    let rest: Vec<_> = (1..5).map(|i| tap("s1", t0 + i * 30_000)).collect();
    let mut resumed = Deck::fold("es", &first, &[], w(), identity);
    resumed.fold_more("es", &rest, &[], w(), identity);
    let r = resumed.cards[&("palabra".to_string(), Direction::Comprehension)]
        .senses
        .values()
        .next()
        .expect("a sense")
        .clone();
    assert_eq!((r.stability, r.difficulty), five);
}

#[test]
fn only_a_scene_source_makes_a_dwell_less_reveal_a_lapse() {
    // The rest of the log is unchanged: ambient, episode and untagged
    // reveals keep the pre-SV-10 treatment, which is what the immutable
    // history was written under.
    assert!(is_deliberate_reveal(Some("chat:read:s1")));
    assert!(!is_deliberate_reveal(Some("episode:e1")));
    assert!(!is_deliberate_reveal(Some("ambient:com.apple.Music")));
    assert!(!is_deliberate_reveal(None));
}

#[test]
fn the_dwell_threshold_is_the_documented_one_second() {
    // The number the founder specified. It lives at Level 2 so a cloud
    // deploy can retune it without shipping an extension release.
    assert_eq!(HOVER_LAPSE_MIN_DWELL_MS, 1_000);
}
