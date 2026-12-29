use super::*;

#[test]
fn review_audio_has_its_own_weight_not_the_bare_one() {
    let mut w = DepthWeights::ANCHORED;
    w.bare_read = 0.0;
    w.bare_heard = 0.0;
    w.bare_relisten = 0.0;
    w.review_audio = 0.9;

    let mut played = enc("hablar", EncounterContext::ReviewAudio, None, 0);
    played.source = Some("review:session".into());
    let mut later = played.clone();
    later.id = uuid::Uuid::new_v4().to_string();
    later.occurred_at_ms = EPOCH + 20 * DAY_MS;

    let deck = Deck::fold("es", &[played, later], &[], w, identity);
    let state = deck.cards[&("hablar".into(), Direction::Comprehension)].senses
        [UNKNOWN_SENSE];
    assert!(
        state.stability > initial_stability(1) * 1.2,
        "review_audio must reinforce on its own weight, got {}",
        state.stability
    );
}

#[test]
fn a_cards_own_audio_prompt_does_not_reinforce_it_before_its_grade() {
    // The reviewer reads the word aloud ~4 s before the user rates. That
    // playback is the QUESTION, not a study event, and must not move the
    // card's anchor into the prediction for that same rating.
    let mut audio = enc(
        "hablar",
        EncounterContext::ReviewAudio,
        None,
        10 * DAY_MS - 4_000,
    );
    audio.source = Some("review:session".into());
    let encs = vec![
        enc("hablar", EncounterContext::Bare, None, 0),
        enc("hablar", EncounterContext::Bare, None, 2 * DAY_MS),
        audio,
    ];
    let revs = vec![rev(
        "hablar",
        "to speak",
        Direction::Comprehension,
        1,
        10 * DAY_MS,
    )];

    let with_prompt = Deck::fold_with_observations(
        "es",
        &encs,
        &revs,
        DepthWeights::ANCHORED,
        identity,
    )
    .1;
    // The control: the identical log with the playback never recorded.
    let without = Deck::fold_with_observations(
        "es",
        &encs[..2],
        &revs,
        DepthWeights::ANCHORED,
        identity,
    )
    .1;

    assert_eq!(
        with_prompt[0].predicted_r, without[0].predicted_r,
        "a card's own prompt audio must not change the prediction for that \
             rating"
    );
    // And sanity: the prediction is a real decayed one, not ~1.0.
    let r = with_prompt[0].predicted_r.unwrap();
    assert!(r < 0.7, "expected 8 days of decay, got {r}");
    assert!(with_prompt[0].elapsed_days.unwrap() > 7.0);
}

#[test]
fn audio_played_outside_a_review_is_still_real_listening_exposure() {
    // Only playbacks tied to a rating are dropped. A replay the user asks
    // for on its own is exposure and must keep counting.
    let mut lone =
        enc("hablar", EncounterContext::ReviewAudio, None, 5 * DAY_MS);
    lone.source = Some("review:session".into());
    let encs = vec![enc("hablar", EncounterContext::Bare, None, 0), lone];
    // The rating is a fortnight later — far outside the prompt window.
    let revs = vec![rev(
        "hablar",
        "to speak",
        Direction::Comprehension,
        1,
        19 * DAY_MS,
    )];

    let with_replay = Deck::fold_with_observations(
        "es",
        &encs,
        &revs,
        DepthWeights::ANCHORED,
        identity,
    )
    .1;
    let without = Deck::fold_with_observations(
        "es",
        &encs[..1],
        &revs,
        DepthWeights::ANCHORED,
        identity,
    )
    .1;

    assert!(
        with_replay[0].elapsed_days.unwrap() < without[0].elapsed_days.unwrap(),
        "the day-5 playback should still have moved the anchor: {:?} vs \
             {:?}",
        with_replay[0].elapsed_days,
        without[0].elapsed_days
    );
    assert!(
        with_replay[0].predicted_r.unwrap() > without[0].predicted_r.unwrap()
    );
}
