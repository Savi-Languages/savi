use super::*;

#[test]
fn kind_strings_round_trip() {
    for kind in [
        WordEventKind::Heard,
        WordEventKind::Read,
        WordEventKind::Mined,
        WordEventKind::Flagged,
        WordEventKind::AnkiSeed,
        WordEventKind::MarkedKnown,
    ] {
        assert_eq!(WordEventKind::parse(kind.as_str()), Some(kind));
    }
    assert_eq!(WordEventKind::parse("nope"), None);
}

#[test]
fn serde_kind_matches_db_strings() {
    // The JSON wire format and the SQLite column must use the same
    // canonical strings, or the TS mirror drifts from the DB.
    let ev = WordEvent::anki_seed("ja", "黙秘", 30, "Mining");
    let json = serde_json::to_string(&ev).unwrap();
    assert!(json.contains("\"anki_seed\""), "json was: {json}");
    assert!(json.contains("\"intervalDays\":30"), "json was: {json}");
}

#[test]
fn evidence_classes_are_disjoint_per_event() {
    let mature =
        WordEvent::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS, "Mining");
    assert!(mature.is_known_evidence() && !mature.is_box_evidence());

    let young =
        WordEvent::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS - 1, "Mining");
    assert!(!young.is_known_evidence() && young.is_box_evidence());

    let heard = WordEvent::heard("ja", "承認", None);
    assert!(
        heard.is_exposure()
            && !heard.is_known_evidence()
            && !heard.is_box_evidence()
    );
}

#[test]
fn classify_untracked_then_new_then_word_box() {
    assert_eq!(classify(None, None, 0), None);
    assert_eq!(classify(None, None, 1), Some(Bucket::New));
    assert_eq!(classify(None, None, 2), Some(Bucket::WordBox));
    assert_eq!(classify(None, None, 9), Some(Bucket::WordBox));
}

#[test]
fn classify_explicit_evidence_beats_exposures() {
    // Known shields from any exposure count.
    assert_eq!(classify(Some(100), None, 50), Some(Bucket::Known));
    // Box evidence beats exposure counting too.
    assert_eq!(classify(None, Some(100), 1), Some(Bucket::WordBox));
}

#[test]
fn classify_latest_explicit_evidence_wins() {
    // marked_known after a flag → Known.
    assert_eq!(classify(Some(200), Some(100), 0), Some(Bucket::Known));
    // a LATER flag re-demotes Known → WordBox.
    assert_eq!(classify(Some(100), Some(200), 0), Some(Bucket::WordBox));
    // tie goes to Known.
    assert_eq!(classify(Some(100), Some(100), 0), Some(Bucket::Known));
}
