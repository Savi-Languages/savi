use super::*;

/// `forms` distinct surfaces, `lines` sentences each — the shape
/// `Deck::encountered_as` stores: grouped by surface, newest first.
fn variants(forms: usize, lines: usize) -> Vec<review::EncounterRef> {
    let mut v = Vec::new();
    for f in 0..forms {
        for l in 0..lines {
            v.push(review::EncounterRef {
                surface: format!("form{f}"),
                source: Some(format!("episode:E:line:{f}-{l}")),
                at_ms: 1_700_000_000_000 + (f * 10 + l) as i64,
            });
        }
    }
    v
}

fn opens_on(vs: &[review::EncounterRef], offset: u64) -> String {
    card_contexts(vs, offset)[0].surface.clone()
}

/// The form a card prompts with must actually vary across the days a card
/// is REVIEWED on — which are spaced, not consecutive.
///
/// The first implementation used `(seed ^ hash) % n` directly. `seed`
/// embeds the day number, so with 8 forms the index was
/// `low3(day) ^ low3(hash)` — and a card on an 8-day interval (an entirely
/// ordinary FSRS interval) drew the SAME form at every single review,
/// forever. This test fails loudly on that. Still load-bearing now that
/// the offset picks the STARTING form rather than the only one.
#[test]
fn form_rotation_does_not_alias_with_regular_review_intervals() {
    let lemma_hash = fxhash("mío");
    for forms in [2usize, 3, 4, 5, 8] {
        let vs = variants(forms, 2);
        for interval in [1i64, 2, 3, 4, 6, 7, 8, 12, 16, 21, 32, 64] {
            let opened: std::collections::HashSet<String> = (0..24)
                .map(|r| {
                    let day = 20_000 + r * interval;
                    let seed = (day as u64) ^ fxhash("user-abc");
                    opens_on(&vs, mix64(seed ^ lemma_hash))
                })
                .collect();
            assert!(
                opened.len() > 1,
                "{forms} forms reviewed every {interval}d always opened on \
                     {opened:?}"
            );
        }
    }
}

/// Over many cards the forms must open about equally — no form should be
/// systematically favoured with the earlier (and thus more frequent)
/// reviews.
#[test]
fn form_rotation_is_evenly_distributed() {
    let vs = variants(4, 3);
    let mut counts: HashMap<String, usize> = HashMap::new();
    for lemma in 0..4000 {
        let seed = 20_000u64 ^ fxhash("user-abc");
        *counts
            .entry(opens_on(
                &vs,
                mix64(seed ^ fxhash(&format!("lemma{lemma}"))),
            ))
            .or_default() += 1;
    }
    assert_eq!(counts.len(), 4, "every form must open some card");
    let expected = 4000 / 4;
    for (form, &c) in &counts {
        let drift = (c as i64 - expected as i64).abs();
        assert!(
            drift < expected as i64 / 5,
            "{form} opened {c}, expected ~{expected}"
        );
    }
}

/// Re-fetching the same session must not reshuffle the prompt.
#[test]
fn form_rotation_is_stable_within_a_session() {
    let vs = variants(3, 2);
    let seed = 20_000u64 ^ fxhash("user-abc");
    let key = |cs: Vec<CardContextDto>| -> Vec<(String, Option<String>)> {
        cs.into_iter().map(|c| (c.surface, c.source)).collect()
    };
    let once = key(card_contexts(&vs, mix64(seed ^ fxhash("mío"))));
    let twice = key(card_contexts(&vs, mix64(seed ^ fxhash("mío"))));
    assert_eq!(
        once, twice,
        "the whole rotation is stable, not just its head"
    );
}

/// The point of serving a list: the learner's SECOND view of a card in one
/// sitting is a different word shape, not the same shape in another
/// sentence.
#[test]
fn successive_contexts_walk_distinct_forms() {
    let vs = variants(3, 3);
    let cs = card_contexts(&vs, 0);
    assert_eq!(cs.len(), vs.len(), "every candidate reaches the client");
    let first_three: Vec<_> =
        cs[..3].iter().map(|c| c.surface.as_str()).collect();
    let distinct: std::collections::HashSet<_> = first_three.iter().collect();
    assert_eq!(
        distinct.len(),
        3,
        "all three forms before any repeat: {first_three:?}"
    );
}

/// `contexts` is additive: `context` stays as its head so a client built
/// against the old contract keeps working, and the two can never disagree
/// about what the card opens on.
#[test]
fn the_legacy_context_field_is_the_first_rotation_entry() {
    let contexts = card_contexts(&variants(3, 2), 5);
    let card = SessionCardDto {
        lemma: "mío".into(),
        direction: review::Direction::Comprehension,
        urgency: 1.0,
        comprehension_gain: 0.5,
        exploration: false,
        senses: Vec::new(),
        context: contexts.first().cloned(),
        contexts,
    };
    let json = serde_json::to_value(&card).expect("serialize");
    assert_eq!(
        json["context"], json["contexts"][0],
        "old and new clients must agree"
    );

    // A word that reached a card through an import has no encounter behind
    // it, and must not serialise an empty rotation the client would then
    // have to distinguish from "no context at all".
    let bare = SessionCardDto {
        lemma: "mío".into(),
        direction: review::Direction::Comprehension,
        urgency: 1.0,
        comprehension_gain: 0.5,
        exploration: false,
        senses: Vec::new(),
        context: None,
        contexts: Vec::new(),
    };
    let json = serde_json::to_value(&bare).expect("serialize");
    assert!(
        json.get("context").is_none(),
        "no context key when there is none"
    );
    assert!(json.get("contexts").is_none(), "no contexts key either");
}
