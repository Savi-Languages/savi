use super::*;

const AT: i64 = 1_753_189_200_000;

/// Bare exposure creates only the placeholder — no meaning was on screen,
/// so none can have been presented.
#[test]
fn bare_exposure_presents_no_meaning() {
    let mut cards = LemmaCards::default();
    cards.touch(
        None,
        None,
        ImplicitEffect::Reinforce {
            weight: 0.05,
            full_anchor_reset: false,
            difficulty_step: 0.0,
            scale_by_retrievability: true,
        },
        AT,
        DepthWeights::ANCHORED.passive_seed_stability,
    );
    cards.touch(
        None,
        None,
        ImplicitEffect::Reinforce {
            weight: 0.05,
            full_anchor_reset: false,
            difficulty_step: 0.0,
            scale_by_retrievability: true,
        },
        AT + 60_000,
        DepthWeights::ANCHORED.passive_seed_stability,
    );

    assert!(
        !cards.meaning_presented(),
        "hearing a form twice taught the form, not the meaning"
    );
}

/// A glossed encounter carries its label — the moment form met meaning.
#[test]
fn a_glossed_encounter_presents_the_meaning() {
    let mut cards = LemmaCards::default();
    cards.touch(
        Some("church"),
        Some("church"),
        ImplicitEffect::Reinforce {
            weight: 0.2,
            full_anchor_reset: true,
            difficulty_step: 0.0,
            scale_by_retrievability: false,
        },
        AT,
        DepthWeights::ANCHORED.passive_seed_stability,
    );

    assert!(cards.meaning_presented());
}

/// A graded review is the strongest presentation of all.
#[test]
fn a_review_presents_the_meaning() {
    let mut cards = LemmaCards::default();
    cards.review(
        "church",
        "church",
        3,
        AT,
        DepthWeights::ANCHORED.passive_seed_stability,
    );

    assert!(cards.meaning_presented());
}

/// Bare exposure AFTER a real sense exists must not un-present it — the
/// placeholder never reappears once a label has been seen.
#[test]
fn later_bare_exposure_does_not_unpresent() {
    let mut cards = LemmaCards::default();
    cards.touch(
        Some("church"),
        Some("church"),
        ImplicitEffect::Reinforce {
            weight: 0.2,
            full_anchor_reset: true,
            difficulty_step: 0.0,
            scale_by_retrievability: false,
        },
        AT,
        DepthWeights::ANCHORED.passive_seed_stability,
    );
    cards.touch(
        None,
        None,
        ImplicitEffect::Reinforce {
            weight: 0.05,
            full_anchor_reset: false,
            difficulty_step: 0.0,
            scale_by_retrievability: true,
        },
        AT + 60_000,
        DepthWeights::ANCHORED.passive_seed_stability,
    );

    assert!(cards.meaning_presented());
}

/// An empty gloss string IS the placeholder key — a blank label presented
/// nothing, and must not count as a meaning.
#[test]
fn an_empty_label_presents_nothing() {
    let mut cards = LemmaCards::default();
    cards.touch(
        Some(""),
        Some(""),
        ImplicitEffect::Reinforce {
            weight: 0.2,
            full_anchor_reset: true,
            difficulty_step: 0.0,
            scale_by_retrievability: false,
        },
        AT,
        DepthWeights::ANCHORED.passive_seed_stability,
    );

    assert!(!cards.meaning_presented(), "a blank label is not a meaning");
}
