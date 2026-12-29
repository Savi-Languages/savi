use super::*;

#[test]
fn the_deck_remembers_the_form_and_line_a_word_was_last_met_in() {
    // A card is keyed and scheduled by lemma, which is the wrong thing to
    // show: the learner heard `mía`, and `mío` is a word they may never
    // have seen written. The fold carries the encounter back out so the
    // prompt can be the form, in the sentence it arrived in.
    let mut first = enc("mío", EncounterContext::Bare, None, DAY_MS);
    first.surface = "mías".into();
    first.source = Some("episode:Show/Ep1:line:12".into());
    let mut latest = enc("mío", EncounterContext::Bare, None, 5 * DAY_MS);
    latest.surface = "mía".into();
    latest.source = Some("episode:Show/Ep2:line:412".into());

    // A real lemmatizer, since the whole point is that the form the
    // learner met differs from the lemma the card is keyed by.
    let posesivo = |_: &TokenEncounter| Some("mío".to_string());
    let deck =
        Deck::fold("es", &[first.clone(), latest.clone()], &[], w(), posesivo);
    let seen = &deck.encountered_as["mío"];
    // BOTH forms are kept, so successive reviews can rotate between them —
    // a card that always prompts `mía` teaches `mía`, not `mío`.
    assert_eq!(
        seen.len(),
        2,
        "distinct forms must all be available to prompt with"
    );
    assert_eq!(seen[0].surface, "mía", "most recent first");
    assert_eq!(seen[0].source.as_deref(), Some("episode:Show/Ep2:line:412"));
    assert_eq!(seen[0].at_ms, EPOCH + 5 * DAY_MS);
    assert_eq!(seen[1].surface, "mías");

    // Meeting a form again in a NEW line adds that line to the form's own
    // group and floats the group to the front — the form is what the
    // learner just met, and the sentence is a second way to show it.
    let mut again = enc("mío", EncounterContext::Bare, None, 9 * DAY_MS);
    again.surface = "mías".into();
    again.source = Some("episode:Show/Ep3:line:7".into());
    let deck = Deck::fold("es", &[first, latest, again], &[], w(), posesivo);
    let seen = &deck.encountered_as["mío"];
    assert_eq!(
        seen.len(),
        3,
        "a second line for a known form is a second slot"
    );
    assert_eq!(seen[0].surface, "mías");
    assert_eq!(seen[0].source.as_deref(), Some("episode:Show/Ep3:line:7"));
    assert_eq!(
        seen[1].surface, "mías",
        "the form's lines stay together, newest first"
    );
    assert_eq!(seen[1].source.as_deref(), Some("episode:Show/Ep1:line:12"));

    // Bounded: a word met in many forms keeps the freshest few.
    let many: Vec<_> = (0..20)
        .map(|i| {
            let mut e =
                enc("x", EncounterContext::Bare, None, (i + 1) * DAY_MS);
            e.surface = format!("form{i}");
            e
        })
        .collect();
    let deck = Deck::fold("es", &many, &[], w(), |_| Some("x".to_string()));
    assert_eq!(deck.encountered_as["x"].len(), MAX_FORM_REFS);
    assert_eq!(
        deck.encountered_as["x"][0].surface, "form19",
        "freshest kept"
    );

    // A source that addresses no line is still carried verbatim — whether
    // it resolves is the client's problem, not the scheduler's.
    let mut ambient = enc("perro", EncounterContext::Bare, None, DAY_MS);
    ambient.source = Some("ambient:Spotify".into());
    let deck = Deck::fold("es", &[ambient], &[], w(), identity);
    assert_eq!(
        deck.encountered_as["perro"][0].source.as_deref(),
        Some("ambient:Spotify")
    );

    // A word that reached the deck without any encounter has no form to
    // show, and must not fabricate one.
    assert!(Deck::fold("es", &[], &[], w(), identity)
        .encountered_as
        .is_empty());
}

#[test]
fn a_word_met_in_only_one_form_still_offers_several_lines() {
    // Rotation's job is to vary what a card shows, and most words are met
    // in exactly one form. Keeping one line per form would freeze those
    // cards on a single sentence forever — the case that needs rotation
    // most is the one a form-only rule cannot help at all.
    let lines: Vec<_> = (0..4)
        .map(|i| {
            let mut e =
                enc("mío", EncounterContext::Bare, None, (i + 1) * DAY_MS);
            e.surface = "mía".into();
            e.source = Some(format!("episode:Show/Ep1:line:{i}"));
            e
        })
        .collect();
    let deck = Deck::fold("es", &lines, &[], w(), |_| Some("mío".to_string()));
    let seen = &deck.encountered_as["mío"];
    assert_eq!(
        seen.len(),
        MAX_LINES_PER_FORM,
        "one form, several sentences"
    );
    assert_eq!(
        seen[0].source.as_deref(),
        Some("episode:Show/Ep1:line:3"),
        "newest line first"
    );
    assert!(seen.iter().all(|v| v.surface == "mía"), "still one form");
}

#[test]
fn meeting_the_same_line_again_refreshes_it_rather_than_taking_a_slot() {
    // Slots are per LINE now, so the guard that used to come free from
    // deduplicating on surface has to be stated: the re-listen loop
    // re-posts the same (surface, source) on every replay, and a word can
    // be heard hundreds of times in one episode. Without this the budget
    // fills with copies of a single sentence.
    let same: Vec<_> = (0..500)
        .map(|i| {
            let mut e =
                enc("perro", EncounterContext::Bare, None, (i + 1) * DAY_MS);
            e.source = Some("episode:Show/Ep1:line:3".into());
            e
        })
        .collect();
    let deck = Deck::fold("es", &same, &[], w(), identity);
    let seen = &deck.encountered_as["perro"];
    assert_eq!(seen.len(), 1, "one line, one slot");
    assert_eq!(
        seen[0].at_ms,
        EPOCH + 500 * DAY_MS,
        "refreshed to the newest hearing"
    );
}

#[test]
fn the_ref_budget_is_spent_breadth_first_so_no_form_is_lost() {
    // 5 forms x 3 lines = 15 candidates for a budget of 8. Truncating the
    // flat most-recent-first list would keep 8 lines belonging to two or
    // three forms and drop whole forms — exactly backwards, since the
    // rotation's primary axis is the FORM. Deliberately uneven so a
    // per-group quota of 8/5 cannot pass this by accident.
    let mut evs = Vec::new();
    let mut at = 0;
    for form in 0..5 {
        for line in 0..(form + 1).min(3) {
            at += DAY_MS;
            let mut e = enc("x", EncounterContext::Bare, None, at);
            e.surface = format!("form{form}");
            e.source = Some(format!("episode:E:line:{form}-{line}"));
            evs.push(e);
        }
    }
    let deck = Deck::fold("es", &evs, &[], w(), |_| Some("x".to_string()));
    let seen = &deck.encountered_as["x"];
    assert_eq!(seen.len(), MAX_FORM_REFS, "the whole budget is spent");
    let forms: std::collections::HashSet<_> =
        seen.iter().map(|v| v.surface.as_str()).collect();
    assert_eq!(
        forms.len(),
        5,
        "every form met must keep at least one line, got {seen:?}"
    );
}

#[test]
fn the_reviewers_own_playback_is_not_a_form_the_learner_met() {
    // The reviewer posts back its own card audio (`review_audio`) and line
    // replay (`line_incidental`) with a `review:tts`/`review:clip` source
    // that addresses no line. Those are real CONTACT — they move exposure
    // — but they are not forms met in the wild, and being the freshest
    // encounter of the exact word under review they would otherwise head
    // every reviewed card's rotation with "the lemma, no sentence".
    let mut met = enc("mío", EncounterContext::Bare, None, DAY_MS);
    met.surface = "mía".into();
    met.source = Some("episode:Show/Ep1:line:12".into());
    let mut played =
        enc("mío", EncounterContext::ReviewAudio, None, 5 * DAY_MS);
    played.source = Some("review:tts".into());
    let mut replayed =
        enc("mío", EncounterContext::LineIncidental, None, 6 * DAY_MS);
    replayed.source = Some("review:clip".into());

    let posesivo = |_: &TokenEncounter| Some("mío".to_string());
    let all = [met.clone(), played, replayed];
    let deck = Deck::fold("es", &all, &[], w(), posesivo);
    let seen = &deck.encountered_as["mío"];
    assert_eq!(seen.len(), 1, "only the form actually met in the wild");
    assert_eq!(seen[0].surface, "mía");

    // ...but hearing the word still counts as contact. Excluding these
    // from the PROMPT must not quietly stop them reinforcing the pair.
    let quiet = Deck::fold("es", &all[..1], &[], w(), posesivo);
    let exposure = |d: &Deck| -> u64 {
        d.cards[&("mío".to_string(), Direction::Comprehension)]
            .exposure
            .values()
            .sum()
    };
    assert!(
        exposure(&deck) > exposure(&quiet),
        "hearing the word is exposure even though it is not a form met"
    );
}

// ---- rotation order -------------------------------------------------

fn eref(surface: &str, line: &str, day: i64) -> EncounterRef {
    EncounterRef {
        surface: surface.into(),
        source: Some(format!("episode:E:line:{line}")),
        at_ms: EPOCH + day * DAY_MS,
    }
}

#[test]
fn rotation_order_visits_every_form_before_showing_one_twice() {
    // Storage is grouped by form; the rotation reads across the groups so
    // the second view of a card is a different WORD SHAPE, not the same
    // shape in a different sentence.
    let variants = vec![
        eref("mía", "l1", 9),
        eref("mía", "l2", 8),
        eref("míos", "l3", 7),
        eref("mío", "l4", 6),
        eref("mío", "l5", 5),
    ];
    let order = rotation_order(&variants, 0);

    let mut sorted = order.clone();
    sorted.sort_unstable();
    assert_eq!(
        sorted,
        (0..variants.len()).collect::<Vec<_>>(),
        "a permutation — every candidate reachable, none twice"
    );

    let first_three: Vec<_> = order[..3]
        .iter()
        .map(|&i| variants[i].surface.as_str())
        .collect();
    let distinct: std::collections::HashSet<_> = first_three.iter().collect();
    assert_eq!(
        distinct.len(),
        3,
        "all three forms before any repeat: {first_three:?}"
    );

    assert!(rotation_order(&[], 7).is_empty(), "no candidates, no order");
}

#[test]
fn the_rotation_offset_moves_the_starting_form_not_the_starting_position() {
    // Rotating the flat slice by `offset` would start the walk mid-form
    // and open two consecutive views on the same surface. This is the
    // failure that test exists to catch.
    let variants = vec![
        eref("a", "a1", 9),
        eref("a", "a2", 8),
        eref("b", "b1", 7),
        eref("c", "c1", 6),
        eref("c", "c2", 5),
    ];
    let opens_on: Vec<_> = (0..4)
        .map(|off| variants[rotation_order(&variants, off)[0]].surface.clone())
        .collect();
    assert_eq!(
        opens_on,
        ["a", "b", "c", "a"],
        "each offset opens on the next FORM"
    );

    // The breadth-first guarantee survives the offset.
    let order = rotation_order(&variants, 1);
    let walk: Vec<_> = order
        .iter()
        .map(|&i| variants[i].surface.as_str())
        .collect();
    assert_eq!(
        walk,
        ["b", "c", "a", "c", "a"],
        "every form, then the second lines"
    );
}
