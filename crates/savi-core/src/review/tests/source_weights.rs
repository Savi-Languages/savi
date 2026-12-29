use super::*;

#[test]
fn bare_for_source_routes_every_chat_modality() {
    let w = DepthWeights::ANCHORED;
    // The contract most likely to regress invisibly: a typo in a source
    // string silently reclassifies an encounter to `bare_read`.
    assert_eq!(w.bare_for_source(Some("chat:read:scene-1")), w.chat_read);
    assert_eq!(w.bare_for_source(Some("chat:heard:scene-1")), w.chat_heard);
    assert_eq!(
        w.bare_for_source(Some("chat:spoken:scene-1")),
        w.chat_spoken
    );
    assert_eq!(w.bare_for_source(Some("chat:echo:scene-1")), w.chat_echo);

    // An unrecognised modality still reads as a chat encounter, not as a
    // subtitle — reading is the one that cannot be wrong here.
    assert_eq!(w.bare_for_source(Some("chat:bogus:x")), w.chat_read);
    assert_eq!(w.bare_for_source(Some("chat")), w.chat_read);

    // Everything that routed before SV-10 still routes the same way.
    assert_eq!(
        w.bare_for_source(Some("ambient:com.apple.Music")),
        w.bare_heard
    );
    assert_eq!(
        w.bare_for_source(Some("episode:Show/Ep1:line:3")),
        w.bare_relisten
    );
    assert_eq!(w.bare_for_source(Some("watch:netflix:1200")), w.bare_read);
    assert_eq!(w.bare_for_source(None), w.bare_read);
}

#[test]
fn unaided_production_outweighs_copying_a_visible_word() {
    // The echo hazard, priced: the app feeds the learner its target words,
    // so repeating a visible one must not earn what recalling it does.
    let w = DepthWeights::ANCHORED;
    assert!(w.chat_spoken > w.chat_read, "producing beats reading");
    assert!(
        w.chat_echo < w.chat_read,
        "copying is shallower than reading"
    );
    assert!(
        w.chat_spoken < 1.0,
        "nobody asked and nobody marked it right"
    );
}

#[test]
fn a_scene_line_moves_stability_more_when_produced_than_when_echoed() {
    // The weights are only real if the fold uses them.
    //
    // Two encounters, a month apart. The FIRST only seeds the card at
    // `passive_seed_stability` whatever its weight (SV-23's finding: for
    // most passively-met cards the stability never leaves that seed), so
    // the weights are indistinguishable until a second encounter lands on
    // an existing card with retrievability below 1.
    let spoken = Deck::fold(
        "es",
        &[
            enc_from("maleta", "chat:spoken:s1", 0),
            enc_from("maleta", "chat:spoken:s1", 30 * DAY_MS),
        ],
        &[],
        DepthWeights::ANCHORED,
        identity,
    );
    let echoed = Deck::fold(
        "es",
        &[
            enc_from("maleta", "chat:echo:s1", 0),
            enc_from("maleta", "chat:echo:s1", 30 * DAY_MS),
        ],
        &[],
        DepthWeights::ANCHORED,
        identity,
    );
    let s = |d: &Deck| {
        d.cards[&("maleta".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .unwrap()
            .stability
    };
    assert!(s(&spoken) > s(&echoed), "{} !> {}", s(&spoken), s(&echoed));
}

#[test]
fn generated_scene_lines_never_become_flashcard_example_sentences() {
    // A model's improvisation is not the same evidence as a line the
    // learner met in the wild, and example sentences are a
    // quality-sensitive surface.
    let deck = Deck::fold(
        "es",
        &[
            enc_from("maleta", "chat:read:s1", 0),
            enc_from("maleta", "watch:netflix:1200", DAY_MS),
        ],
        &[],
        DepthWeights::ANCHORED,
        identity,
    );
    let refs = deck
        .encountered_as
        .get("maleta")
        .expect("the wild line is kept");
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0].source.as_deref(), Some("watch:netflix:1200"));

    // But the exposure itself still counts — it was real contact.
    assert!(deck
        .cards
        .contains_key(&("maleta".to_string(), Direction::Comprehension)));
}

#[test]
fn bare_weight_routes_on_source_prefix() {
    let mut w = DepthWeights::ANCHORED;
    w.bare_read = 0.11;
    w.bare_heard = 0.22;
    w.bare_relisten = 0.33;

    assert_eq!(w.bare_for_source(Some("watch:ep7:line:12")), 0.11);
    assert_eq!(w.bare_for_source(Some("ambient:Spotify")), 0.22);
    assert_eq!(w.bare_for_source(Some("episode:abc123")), 0.33);
    // Unknown and missing provenance fall back to the on-screen reading
    // case, which is the one the hand-set number was reasoned about.
    assert_eq!(w.bare_for_source(Some("something-new:x")), 0.11);
    assert_eq!(w.bare_for_source(None), 0.11);
    assert_eq!(w.bare_for_source(Some("watch")), 0.11);
}

#[test]
fn split_bare_weights_reach_the_fold_and_move_stability_apart() {
    // Same word, same instant, different provenance: a heard encounter
    // worth 10x a read one must leave a strictly stronger card.
    let mut w = DepthWeights::ANCHORED;
    w.bare_read = 0.02;
    w.bare_heard = 0.90;

    let stability_after = |source: &str| {
        let encs = vec![
            enc_from("hablar", source, 0),
            enc_from("hablar", source, 20 * DAY_MS),
        ];
        Deck::fold("es", &encs, &[], w, identity).cards
            [&("hablar".into(), Direction::Comprehension)]
            .senses[UNKNOWN_SENSE]
            .stability
    };

    let read = stability_after("watch:ep1:line:3");
    let heard = stability_after("ambient:Spotify");
    assert!(
        heard > read * 1.5,
        "heard {heard} should outgrow read {read} when its weight is 45x"
    );
}
