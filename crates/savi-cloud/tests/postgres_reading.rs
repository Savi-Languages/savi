//! Opt-in integration check; use an isolated local database for rollout review.
#![cfg(feature = "postgres")]

use savi_cloud::{
    reading::{Document, Progress, Record},
    store::{PgStore, Store},
};

#[tokio::test]
async fn reading_migration_and_account_scoped_progress_roundtrip() {
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        eprintln!("READING_TEST_DATABASE_URL unset — skipping isolated Postgres test");
        return;
    };
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    store.migrate().await.unwrap(); // The deployed service restarts safely.
    let user = format!("reading-test-{}", uuid::Uuid::new_v4());
    let other = format!("{user}-other");
    let document: Document = serde_json::from_value(serde_json::json!({
        "id": uuid::Uuid::new_v4().to_string(), "title": "Reading SQL check",
        "lang": "ja", "source": serde_json::json!({"kind":"episode","episodeKey":"capture:ja","episodeId":"Show/2","captureId":"capture","showKey":"netflix:1","showTitle":"Show","transcriptHash":"a".repeat(64),"sidecarHash":"b".repeat(64),"audioMd5":null,"adapterVersion":1,"transcriptScope":"raw-track","audioCoverage":"complete"}),
        "sentences": [{ "text": "猫が歩く。", "startMs": 0, "endMs": 1500, "sourceCue": {"index":302,"startMs":8000,"endMs":9500} }, {"text":"次の文。"}]
    }))
    .unwrap();
    let id = document.id.clone();
    let proposed = Record {
        document,
        progress: Progress::default(),
        version: 1,
        updated_at_ms: 1,
    };
    let (saved, created) = store.reading_create(&user, proposed.clone()).await.unwrap();
    assert!(created);
    assert!(!store.reading_create(&user, proposed).await.unwrap().1);
    assert!(store.reading_get(&other, &id).await.unwrap().is_none());
    assert!(store.reading_list(&other).await.unwrap().is_empty());
    let progress = Progress {
        audio_ms: 800,
        sentence: 1,
        started_at_ms: Some(100),
        last_read_at_ms: Some(200),
        bookmarks: vec![0],
        ..Progress::default()
    };
    let updated = store
        .reading_update(&user, &id, 1, progress.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(updated.version, 2);
    assert!(store
        .reading_update(&user, &id, 1, progress)
        .await
        .unwrap()
        .is_none());
    // A separate connection models another device/server request, not an in-memory cache.
    let second_device = PgStore::connect_for_tests(&url).await.unwrap();
    let reopened = second_device
        .reading_get(&user, &id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reopened.document, saved.document);
    assert_eq!(reopened.progress.audio_ms, 800);
    let list = second_device.reading_list(&user).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].version, 2);
    assert_eq!(list[0].source, saved.document.source);
    assert_eq!(list[0].preview, "次の文。");
    assert_eq!(reopened.progress.started_at_ms, Some(100));
    assert_eq!(list[0].progress.last_read_at_ms, Some(200));
    assert_eq!(list[0].progress.audio_ms, 800);
    assert_eq!(list[0].progress.bookmarks, vec![0]);
}
