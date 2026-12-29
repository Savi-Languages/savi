use super::*;

#[test]
fn parses_metadata_fields_and_sorts_track_langs() {
    let meta = parse_metadata(meta_json()).unwrap();
    assert_eq!(meta.id, "abc12345678");
    assert_eq!(meta.title.as_deref(), Some("Nihongo no Ressun"));
    assert_eq!(meta.duration_ms, Some(1_234_500));
    assert_eq!(meta.language.as_deref(), Some("ja"));
    assert_eq!(
        meta.manual_langs,
        vec!["en", "ja"],
        "sorted, live_chat dropped"
    );
    assert_eq!(meta.auto_langs, vec!["fr", "ja"]);
}

#[test]
fn metadata_tolerates_absent_optional_fields() {
    let meta = parse_metadata(r#"{"id": "abc12345678"}"#).unwrap();
    assert_eq!(meta.title, None);
    assert_eq!(meta.duration_ms, None, "live streams have no duration");
    assert_eq!(meta.language, None);
    assert!(meta.manual_langs.is_empty() && meta.auto_langs.is_empty());
}

#[test]
fn metadata_requires_an_id_and_rejects_junk() {
    assert!(matches!(
        parse_metadata("{}"),
        Err(YoutubeError::Metadata(_))
    ));
    assert!(matches!(
        parse_metadata("not json"),
        Err(YoutubeError::Metadata(_))
    ));
}

#[test]
fn zero_and_negative_durations_are_treated_as_absent() {
    for d in ["0", "-1", "null"] {
        let json = format!(r#"{{"id": "abc12345678", "duration": {d}}}"#);
        assert_eq!(
            parse_metadata(&json).unwrap().duration_ms,
            None,
            "duration {d}"
        );
    }
}

// ── Track selection ──────────────────────────────────────────────────
