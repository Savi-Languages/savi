use super::HeardTextBody;
use savi_core::encounter::EncounterContext;

fn body(json: serde_json::Value) -> HeardTextBody {
    serde_json::from_value(json).expect("HeardTextBody")
}

/// Playback exposure has always meant `bare`, and old clients send no
/// context at all. The field must default to that rather than to whatever
/// the enum's first variant happens to be after a future reorder.
#[test]
fn an_absent_context_still_means_bare() {
    let b = body(serde_json::json!({ "lang": "es", "text": "no es mía" }));
    assert_eq!(b.encounter_context, None);
    assert_eq!(
        b.encounter_context.unwrap_or_default(),
        EncounterContext::Bare
    );
    assert_eq!(b.focus_surface, None);
}

#[test]
fn the_reviewer_shape_round_trips() {
    let b = body(serde_json::json!({
        "lang": "es",
        "text": "No es mía.",
        "source": "review:tts",
        "encounterContext": "line_incidental",
        "focusSurface": "mía",
        "focusContext": "review_audio",
    }));
    assert_eq!(b.encounter_context, Some(EncounterContext::LineIncidental));
    assert_eq!(b.focus_context, Some(EncounterContext::ReviewAudio));
    assert_eq!(b.focus_surface.as_deref(), Some("mía"));
}

/// The wire strings are the contract across four stores and the TS mirror.
#[test]
fn the_new_contexts_use_their_canonical_strings() {
    assert_eq!(EncounterContext::ReviewAudio.as_str(), "review_audio");
    assert_eq!(EncounterContext::LineIncidental.as_str(), "line_incidental");
    for c in [
        EncounterContext::ReviewAudio,
        EncounterContext::LineIncidental,
    ] {
        assert_eq!(
            EncounterContext::parse(c.as_str()),
            Some(c),
            "{c:?} must round-trip"
        );
    }
}
