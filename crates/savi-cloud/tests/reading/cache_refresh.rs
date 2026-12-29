use super::fixtures::{app, app_with_store, book, call};
use super::*;

#[tokio::test]
async fn savi_cutover_fences_warm_anki_and_coverage_caches_across_instances() {
    use savi_cloud::{review_pipeline::Knowledge, store::Store};
    let store = Arc::new(InMemoryStore::default());
    let app = app_with_store(store.clone());
    let sibling = app_with_store(store.clone());
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    store
        .watch_context_put("a", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let terms = json!({"lang":"ja",
        "terms":[{"lemma":"猫","surface":"猫","reportable":true},
    {"lemma":"食べる","surface":"食べない","reportable":true}]});
    let (_, before) =
        call(&app, "a", "POST", "/v2/study/coverage", terms).await;
    assert_eq!(before["labels"][0]["status"], "known");
    assert_eq!(
        call(
            &sibling,
            "a",
            "PUT",
            "/v2/watch-review/baseline",
            json!({"records":[Knowledge{id:"eat".into(),
        forms:vec!["食べる".into()],
        meaning:"eat".into(),
        source:"confirmed".into(),
        points:vec![]}]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, after) = call(
        &app,
        "a",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":before["termsKey"],
    "previous":before["revision"]}),
    )
    .await;
    assert_eq!(
        after["labels"][0]["status"], "no_evidence",
        "missing baseline entry must not retain an old Anki label: {after}"
    );
    assert_eq!(
        after["labels"][1]["status"], "known",
        "new baseline must invalidate unchanged event coverage: {after}"
    );
    let (_, same) = call(
        &app,
        "a",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":before["termsKey"],
    "previous":after["revision"]}),
    )
    .await;
    assert!(
        same.get("labels").is_none(),
        "unchanged coverage must return a compact receipt"
    );
    let revision_reads = store.revision_reads();
    let vocabulary_reads = store.vocabulary_snapshot_reads();
    for _ in 0..20 {
        let (_, same) = call(
            &app,
            "a",
            "POST",
            "/v2/study/coverage",
            json!({"lang":"ja",
            "termsKey":before["termsKey"],
        "previous":after["revision"]}),
        )
        .await;
        assert!(same.get("labels").is_none());
    }
    assert_eq!(
        store.revision_reads(),
        revision_reads,
        "observed cutover must not cause per-line revision queries"
    );
    assert_eq!(store.vocabulary_snapshot_reads(), vocabulary_reads);
}

#[tokio::test]
async fn explicit_coverage_refresh_sees_sibling_correction_before_ttl() {
    use savi_cloud::{review_pipeline::Knowledge, store::Store};
    let store = Arc::new(InMemoryStore::default());
    store
        .review_import(
            "a",
            vec![Knowledge {
                id: "eat".into(),
                forms: vec!["食べる".into()],
                meaning: "eat".into(),
                source: "confirmed".into(),
                points: vec![],
            }],
        )
        .await
        .unwrap();
    let app = app_with_store(store.clone());
    let sibling = app_with_store(store.clone());
    let terms = json!({
        "lang":"ja",
        "terms":[{"lemma":"食べる","surface":"食べる","reportable":true}]
    });
    let (_, before) =
        call(&app, "a", "POST", "/v2/study/coverage", terms.clone()).await;
    assert_eq!(before["labels"][0]["bucket"], "known");
    let (_, other) =
        call(&app, "other", "POST", "/v2/study/coverage", terms).await;
    let mut action =
        savi_core::encounter::LearningAction::flagged("ja", "食べる", None);
    action.occurred_at_ms = 1000;
    assert_eq!(
        call(
            &sibling,
            "a",
            "POST",
            "/v2/events",
            json!({"actions":[action]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let request = json!({
        "lang":"ja",
        "termsKey":before["termsKey"],
        "previous":before["revision"]
    });
    let (_, stale) =
        call(&app, "a", "POST", "/v2/study/coverage", request.clone()).await;
    assert!(
        stale.get("labels").is_none(),
        "ordinary sibling reads may retain the bounded cache"
    );
    let mut fresh = request;
    fresh["fresh"] = json!(true);
    let (_, corrected) =
        call(&app, "a", "POST", "/v2/study/coverage", fresh).await;
    assert_eq!(corrected["labels"][0]["bucket"], "word_box", "{corrected}");
    let reads = store.revision_reads();
    let (_, unchanged) = call(
        &app,
        "other",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":other["termsKey"],
    "previous":other["revision"]}),
    )
    .await;
    assert!(unchanged.get("labels").is_none());
    assert_eq!(
        store.revision_reads(),
        reads,
        "refresh must preserve another account's warm revision"
    );

    // A later sibling write is observed by the ordinary five-second TTL even
    // without an explicit refresh. This exercises the real monotonic clock.
    let mut action =
        savi_core::encounter::LearningAction::marked_known("ja", "食べる");
    // Corrections order by event time, then UUID. Keep the fixture's later
    // action strictly later even when both requests complete in one
    // millisecond.
    action.occurred_at_ms = 2000;
    assert_eq!(
        call(
            &sibling,
            "a",
            "POST",
            "/v2/events",
            json!({"actions":[action]})
        )
        .await
        .0,
        StatusCode::OK
    );
    tokio::time::sleep(std::time::Duration::from_millis(5100)).await;
    let (_, expired) = call(
        &app,
        "a",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":before["termsKey"],
    "previous":corrected["revision"]}),
    )
    .await;
    assert_eq!(expired["labels"][0]["bucket"], "known", "{expired}");
}

#[tokio::test]
async fn baseline_cutover_refreshes_reading_and_episode_labels() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let writer = app_with_store(store.clone());
    let reader = app_with_store(store.clone());
    let episode_reader = app_with_store(store.clone());
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    store
        .watch_context_put("a", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let correction =
        savi_core::encounter::LearningAction::marked_known("ja", "犬");
    assert_eq!(
        call(
            &writer,
            "a",
            "POST",
            "/v2/events",
            json!({"actions":[correction]})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert!(
        store.review_revision("a").await.unwrap() > 0,
        "revision zero is not a reliable cutover marker"
    );
    let mut document = book();
    document["sentences"][0]["text"] = json!("猫が食べる。");
    assert_eq!(
        call(&writer, "a", "POST", "/v2/reading", document).await.0,
        StatusCode::CREATED
    );
    let evidence_path = format!("/v2/reading/{ID}/evidence");
    let episode = json!({
        "episodeId":"fixture",
        "lang":"ja",
        "lines":[{"index":0,"text":"猫が食べる。"}]
    });
    let (_, before_reading) =
        call(&reader, "a", "GET", &evidence_path, Value::Null).await;
    let (_, before_episode) = call(
        &episode_reader,
        "a",
        "POST",
        "/v2/study/episode",
        episode.clone(),
    )
    .await;
    for tokens in [
        &before_reading["sentences"][0]["tokens"],
        &before_episode["annotated"]["lines"][0]["tokens"],
    ] {
        assert_eq!(
            tokens
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["text"] == "猫")
                .unwrap()["status"],
            "known"
        );
    }
    assert_eq!(
        call(
            &writer,
            "a",
            "PUT",
            "/v2/watch-review/baseline",
            json!({"records":[{"id":"eat",
        "forms":["食べる"],
        "meaning":"eat",
        "source":"confirmed",
        "points":[]}]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, after_reading) =
        call(&reader, "a", "GET", &evidence_path, Value::Null).await;
    let (_, after_episode) =
        call(&episode_reader, "a", "POST", "/v2/study/episode", episode).await;
    for tokens in [
        &after_reading["sentences"][0]["tokens"],
        &after_episode["annotated"]["lines"][0]["tokens"],
    ] {
        let tokens = tokens.as_array().unwrap();
        assert_eq!(
            tokens.iter().find(|t| t["text"] == "猫").unwrap()["status"],
            "no_evidence"
        );
        assert_eq!(
            tokens.iter().find(|t| t["text"] == "食べる").unwrap()["status"],
            "known"
        );
    }
    let eat = after_episode["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["text"] == "食べる")
        .unwrap();
    assert_eq!(
        eat["bucket"], "known",
        "status and bucket must use the same post-cutover projection"
    );
    assert!(!after_episode["annotated"]["lines"][0]["flagLemmas"]
        .as_array()
        .unwrap()
        .contains(&json!("食べる")));
}
