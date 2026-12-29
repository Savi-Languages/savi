use super::*;

#[test]
fn prefers_human_captions() {
    let meta = meta_with(Some("ja"), &["ja"], &["ja"]);
    let choice = choose_track(&meta, "ja", true).unwrap();
    assert_eq!(
        choice,
        TrackChoice {
            lang_tag: "ja".into(),
            trust: CaptionTrust::Human
        }
    );
}

#[test]
fn human_variant_beats_an_exact_auto_match() {
    // Human `ja-JP` is better data than auto `ja`, tier before tag.
    let meta = meta_with(Some("ja"), &["ja-JP"], &["ja"]);
    let choice = choose_track(&meta, "ja", true).unwrap();
    assert_eq!(choice.trust, CaptionTrust::Human);
    assert_eq!(choice.lang_tag, "ja-JP");
}

#[test]
fn picks_the_plain_tag_over_variants_within_a_tier() {
    let meta = meta_with(Some("es"), &["es-419", "es", "es-ES"], &[]);
    assert_eq!(choose_track(&meta, "es", false).unwrap().lang_tag, "es");
}

#[test]
fn falls_back_to_the_shortest_variant_when_no_exact_tag_exists() {
    let meta = meta_with(Some("es"), &["es-419", "es-ES"], &[]);
    assert_eq!(
        choose_track(&meta, "es", false).unwrap().lang_tag,
        "es-ES",
        "shortest, then lexical"
    );
}

#[test]
fn matches_a_requested_variant_tag_by_base_language() {
    let meta = meta_with(Some("ja"), &["ja"], &[]);
    assert_eq!(choose_track(&meta, "ja-JP", false).unwrap().lang_tag, "ja");
}

#[test]
fn auto_captions_need_an_explicit_opt_in() {
    let meta = meta_with(Some("ja"), &[], &["ja"]);
    let err = choose_track(&meta, "ja", false).unwrap_err();
    assert!(
        matches!(err, YoutubeError::AutoNotAllowed { .. }),
        "got: {err:?}"
    );

    let choice = choose_track(&meta, "ja", true).unwrap();
    assert_eq!(choice.trust, CaptionTrust::Auto);
}

#[test]
fn machine_translated_tracks_are_refused_even_with_the_opt_in() {
    // An English video offering "Japanese (auto-generated)" is offering a
    // translation of English ASR. Its text never matches the audio.
    let meta = meta_with(Some("en"), &[], &["en", "ja"]);
    let err = choose_track(&meta, "ja", true).unwrap_err();
    match err {
        YoutubeError::TranslatedRefused { ref lang, ref from } => {
            assert_eq!(lang, "ja");
            assert_eq!(from.as_deref(), Some("en"));
        }
        other => panic!("expected TranslatedRefused, got: {other:?}"),
    }
}

#[test]
fn a_human_track_is_still_accepted_in_a_foreign_language_video() {
    // Author-uploaded Japanese subs on an English video are a real
    // translation done by a human — not the ASR-translation trap.
    let meta = meta_with(Some("en"), &["ja"], &["en", "ja"]);
    assert_eq!(
        choose_track(&meta, "ja", false).unwrap().trust,
        CaptionTrust::Human
    );
}

#[test]
fn unknown_spoken_language_lets_auto_through_under_the_opt_in() {
    let meta = meta_with(None, &[], &["ja"]);
    assert!(
        choose_track(&meta, "ja", false).is_err(),
        "still needs the opt-in"
    );
    assert_eq!(
        choose_track(&meta, "ja", true).unwrap().trust,
        CaptionTrust::Auto
    );
}

#[test]
fn no_track_at_all_names_what_was_available() {
    let meta = meta_with(Some("en"), &["en"], &["en"]);
    let err = choose_track(&meta, "ja", true).unwrap_err();
    let message = err.to_string();
    assert!(matches!(err, YoutubeError::NoTrack { .. }), "got: {err:?}");
    assert!(message.contains("human: [en]"), "message was: {message}");
    assert!(
        message.contains("ASR path"),
        "should point at the fallback: {message}"
    );
}

// ── Rolling-window collapse ──────────────────────────────────────────
