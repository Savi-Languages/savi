//! Opt-in integration check; use an isolated local database for rollout review.
#![cfg(feature = "postgres")]

use savi_cloud::{
    reading::{Document, Progress, Record},
    store::{PgStore, Store},
};
use sqlx::{Connection, PgConnection};

#[tokio::test]
async fn reading_migration_and_account_scoped_progress_roundtrip() {
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        eprintln!(
            "READING_TEST_DATABASE_URL unset — skipping isolated Postgres test"
        );
        return;
    };
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    store.migrate().await.unwrap(); // The deployed service restarts safely.
    let mut connection = PgConnection::connect(&url).await.unwrap();
    let private: bool = sqlx::query_scalar(
        "SELECT relrowsecurity FROM pg_class \
         WHERE oid = 'reading_documents'::regclass",
    )
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert!(private, "Reading data requires row-level security");
    let user = format!("reading-test-{}", uuid::Uuid::new_v4());
    let other = format!("{user}-other");
    let document: Document = serde_json::from_value(serde_json::json!({
        "id": uuid::Uuid::new_v4().to_string(), "title": "Reading SQL check",
        "source": {
            "kind":"episode",
            "episodeKey":"pg-capture:ja",
            "episodeId":"Show/one",
            "captureId":"pg-capture",
            "showKey":"show",
            "showTitle":"Show",
            "transcriptHash":"a".repeat(64),
            "sidecarHash":"b".repeat(64),
            "audioMd5":"c".repeat(32),
            "adapterVersion":1,
            "transcriptScope":"raw-track",
            "audioCoverage":"complete"
            },
        "origin": "device-capture",
             "lang": "ja",
         "sentences": [{ "text": "猫が歩く。", "startMs": 0, "endMs": 1500 }]
    }))
    .unwrap();
    let id = document.id.clone();
    let proposed = Record {
        document,
        progress: Progress::default(),
        version: 1,
        updated_at_ms: 1,
    };
    let (saved, created) =
        store.reading_create(&user, proposed.clone()).await.unwrap();
    assert!(created);
    assert!(!store.reading_create(&user, proposed).await.unwrap().1);
    assert!(store.reading_get(&other, &id).await.unwrap().is_none());
    assert!(store.reading_list(&other).await.unwrap().is_empty());
    let progress = Progress {
        audio_ms: 800,
        started_at_ms: Some(1000),
        last_read_at_ms: Some(2000),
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
    let reopened = store.reading_get(&user, &id).await.unwrap().unwrap();
    assert_eq!(reopened.document, saved.document);
    assert_eq!(reopened.progress.audio_ms, 800);
    let list = store.reading_list(&user).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].source, saved.document.source);
    assert_eq!(list[0].origin.as_deref(), Some("device-capture"));
    assert_eq!(list[0].preview, "猫が歩く。");
    assert_eq!(list[0].progress.last_read_at_ms, Some(2000));
    assert_eq!(list[0].version, 2);
    assert_eq!(list[0].progress.audio_ms, 800);
    assert_eq!(list[0].progress.bookmarks, vec![0]);
}
