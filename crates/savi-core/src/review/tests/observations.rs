use super::*;

#[test]
fn observations_are_recorded_before_the_rating_is_applied() {
    // The anti-leakage test. Two identical histories differing ONLY in the
    // grade given: the recorded prediction must be identical, because the
    // model cannot have known the answer when it made it.
    let history = |rating: u8| {
        let encs = vec![
            enc("hablar", EncounterContext::Glossed, Some("to speak"), 0),
            enc(
                "hablar",
                EncounterContext::Glossed,
                Some("to speak"),
                3 * DAY_MS,
            ),
        ];
        let revs = vec![rev(
            "hablar",
            "to speak",
            Direction::Comprehension,
            rating,
            10 * DAY_MS,
        )];
        let (_, obs) = Deck::fold_with_observations(
            "es",
            &encs,
            &revs,
            DepthWeights::ANCHORED,
            identity,
        );
        obs
    };

    let failed = history(1);
    let easy = history(4);
    assert_eq!(failed.len(), 1);
    assert_eq!(easy.len(), 1);
    assert_eq!(
        failed[0].predicted_r, easy[0].predicted_r,
        "the prediction must not depend on the grade it is predicting"
    );
    assert!(!failed[0].recalled && easy[0].recalled);
    assert_eq!(failed[0].prior_reviews, 0, "first rating of this card");
}

#[test]
fn a_review_with_no_prior_history_has_no_prediction() {
    // R = 1.0 by construction, not by inference: `seed_for` anchors at
    // now, so nothing has decayed. These rows must be excluded from a fit,
    // and `None` is how the trainer is told.
    let revs = vec![rev("hablar", "to speak", Direction::Comprehension, 1, 0)];
    let (_, obs) = Deck::fold_with_observations(
        "es",
        &[],
        &revs,
        DepthWeights::ANCHORED,
        identity,
    );
    assert_eq!(obs.len(), 1);
    assert_eq!(obs[0].predicted_r, None);

    // With history, the prediction exists and has actually decayed.
    let encs = vec![enc("hablar", EncounterContext::Bare, None, 0)];
    let revs = vec![rev(
        "hablar",
        "to speak",
        Direction::Comprehension,
        1,
        9 * DAY_MS,
    )];
    let (_, obs) = Deck::fold_with_observations(
        "es",
        &encs,
        &revs,
        DepthWeights::ANCHORED,
        identity,
    );
    let r = obs[0].predicted_r.expect("prior state exists");
    assert!(r > 0.0 && r < 1.0, "expected a decayed prediction, got {r}");
}

#[test]
fn fold_and_fold_with_observations_agree_on_the_deck() {
    // One replay, not two. If these ever diverge, the trainer is fitting a
    // model the product does not ship.
    let encs = vec![
        enc_from("hablar", "ambient:Spotify", 0),
        enc(
            "hablar",
            EncounterContext::Glossed,
            Some("to speak"),
            2 * DAY_MS,
        ),
        enc_from("hablar", "watch:ep1:line:9", 5 * DAY_MS),
    ];
    let revs = vec![
        rev(
            "hablar",
            "to speak",
            Direction::Comprehension,
            3,
            9 * DAY_MS,
        ),
        rev("hablar", "to speak", Direction::Production, 1, 20 * DAY_MS),
    ];
    let w = DepthWeights::ANCHORED;
    let plain = Deck::fold("es", &encs, &revs, w, identity);
    let (with_obs, obs) =
        Deck::fold_with_observations("es", &encs, &revs, w, identity);

    for dir in [Direction::Comprehension, Direction::Production] {
        let a = &plain.cards[&("hablar".into(), dir)].senses;
        let b = &with_obs.cards[&("hablar".into(), dir)].senses;
        assert_eq!(a, b, "{dir:?} states must match");
    }
    assert_eq!(obs.len(), 2);
    // The production card was cross-reinforced by the comprehension rating
    // at day 9, but `touch` does not increment `reviews` — so its own first
    // rating still reports zero prior GRADED reviews. That distinction is
    // what makes `prior_reviews == 0` mean "state built purely from
    // implicit evidence", which is what the trainer relies on.
    assert_eq!(
        obs[1].prior_reviews, 0,
        "a cross-direction touch is not a rating"
    );
    assert!(
        obs[1].predicted_r.is_some(),
        "the cross touch still left state to predict from"
    );
}

// ---- SV-23: the weight vector ------------------------------------------
