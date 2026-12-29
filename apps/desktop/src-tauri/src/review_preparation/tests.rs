use super::*;
#[test]
fn local_transcripts_require_explicit_sync_consent() {
    for consent in [Value::Null, json!({"enabled":false}), json!(true)] {
        assert!(!upload_allowed(&json!({"settings":{
            "saviBackgroundReview":{"value":true},
             "transcriptSync":{"value":consent}
        }})));
    }
    assert!(upload_allowed(&json!({"settings":{
        "saviBackgroundReview":{"value":true},
         "transcriptSync":{"value":{"enabled":true}}
    }})));
    assert!(!upload_allowed(
        &json!({"settings":{"transcriptSync":{"value":{"enabled":true}}}})
    ));
}

#[test]
fn source_conflict_receipts_survive_restart_and_retry_on_change() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("conflicts.json");
    let summary = json!({"id":"one","sidecarRevision":1});
    let receipts = HashMap::from([("a".to_owned(), fingerprint(&summary))]);
    persist_revisions(&path, &receipts).unwrap();
    let restored =
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert!(receipt_matches(&restored, "a", &summary));
    assert!(!receipt_matches(
        &restored,
        "a",
        &json!({"id":"one","sidecarRevision":2})
    ));
    assert!(!receipt_matches(&restored, "other-account", &summary));
    assert_eq!(
        fingerprint(&json!("hello")),
        "5aa762ae383fbb727af3c7a36d4940a5b8c40a989452d2304fc958ff3f354e7a"
    );
}
#[test]
fn retries_back_off_and_conflicts_never_replace_divergent_sources() {
    assert_eq!(retry_delay(1), 30);
    assert_eq!(retry_delay(20), 3600);
    let ids = vec!["a".into(), "b".into()];
    assert!(compatible_manifest(
        &json!({"revision":2,"analysisIds":["a","b"]}),
        &ids
    ));
    assert!(!compatible_manifest(
        &json!({"revision":2,"analysisIds":["a"]}),
        &ids
    ));
    assert!(!compatible_manifest(
        &json!({"revision":2,"analysisIds":["c"]}),
        &ids
    ));
    assert!(!compatible_manifest(
        &json!({"revision":2,"analysisIds":[],"deleted":true}),
        &ids
    ));
}
#[test]
fn revision_cursors_survive_restart_and_keep_other_accounts() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("revisions.json");
    let mut cursors: HashMap<String, i64> = HashMap::from([
        ("account-a:source".into(), 1),
        ("account-b:source".into(), 3),
    ]);
    persist_revisions(&path, &cursors).unwrap();
    cursors.insert("account-a:source".into(), 2);
    persist_revisions(&path, &cursors).unwrap();
    let restored: HashMap<String, i64> =
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(restored["account-a:source"], 2);
    assert_eq!(restored["account-b:source"], 3);
}
#[test]
fn source_timeline_and_context_survive_preparation_without_interest() {
    let e = json!({
        "id":"show/one",
        "captureId":"netflix_123",
        "lang":"ja",
        "title":"episode"
    });
    let s = json!({"lang":"ja",
        "lines":[{"text":"前","sourceStartMs":1000,"startMs":0,"endMs":1000},
    {"text":"食べない","sourceStartMs":9000,"startMs":1000,"endMs":2500}]});
    let lines = cue_batch(&e, &s);
    assert_eq!(lines[1]["lineStartMs"], 9000);
    assert_eq!(lines[1]["lineEndMs"], 10500);
    assert_eq!(lines[1]["context"], json!(["前"]));
    assert_eq!(lines[1]["episodeId"], "netflix_123");
    assert_eq!(lines[1]["dwellMs"], 0);
}
#[test]
fn absent_source_times_and_wrong_languages_are_not_guessed() {
    let e = json!({"id":"one","lang":"ja"});
    let s = json!({
        "lang":"ja",
        "lines":[{"text":"文","startMs":0,"endMs":1000}]
    });
    assert!(cue_batch(&e, &s).is_empty());
    assert!(cue_batch(&json!({"id":"one","lang":"en"}), &s).is_empty());
}
