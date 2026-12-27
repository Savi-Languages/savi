//! Opt-in integration check; use an isolated local database for rollout review.
#![cfg(feature = "postgres")]

use savi_cloud::{
    reading::{Document, Progress, Record},
    store::{PgStore, Store},
};
use sqlx::{Connection, PgConnection};

#[tokio::test]
async fn reading_upgrade_preserves_legacy_progress_and_enables_rls() {
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        return;
    };
    let mut conn = PgConnection::connect(&url).await.unwrap();
    let mut tx = conn.begin().await.unwrap();
    let schema = format!("legacy_{}", uuid::Uuid::new_v4().simple());
    // Reproduce 0026 without touching other tests' tables or ledger.
    let legacy = format!(
        "CREATE SCHEMA {schema};
         SET LOCAL search_path TO {schema};
         CREATE TABLE reading_documents (
             user_id TEXT NOT NULL, id TEXT NOT NULL,
             document TEXT NOT NULL, summary TEXT NOT NULL,
             progress TEXT NOT NULL,
             version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
             updated_at_ms BIGINT NOT NULL,
             PRIMARY KEY (user_id, id)
         );
         CREATE INDEX reading_documents_recent
             ON reading_documents(user_id, updated_at_ms DESC);"
    );
    sqlx::raw_sql(&legacy).execute(&mut *tx).await.unwrap();
    let document = r#"{"title":"雨の日の手紙"}"#;
    let progress = r#"{"audioMs":800,"bookmarks":[0,2]}"#;
    sqlx::query(
        "INSERT INTO reading_documents VALUES
         ('reader', 'book', $1, '{}', $2, 26, 1700000000000)",
    )
    .bind(document)
    .bind(progress)
    .execute(&mut *tx)
    .await
    .unwrap();
    let upgrade = include_str!("../migrations/0034_reading_documents.sql");
    sqlx::raw_sql(upgrade).execute(&mut *tx).await.unwrap();
    let row: (String, String, i64, bool) = sqlx::query_as(
        "SELECT document, progress, version,
                (SELECT relrowsecurity FROM pg_class
                 WHERE oid = 'reading_documents'::regclass)
         FROM reading_documents WHERE user_id = 'reader' AND id = 'book'",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(row, (document.to_owned(), progress.to_owned(), 26, true));
    // A legacy document can contain NULs before Review is installed.
    // Run both migrations against this test schema, then repeat the
    // forward repair as if the original 0035 was already recorded.
    let raw = r#"{"lang":"ja","sentences":[{"text":"a\u0000b"}]}"#;
    sqlx::query(
        "INSERT INTO reading_documents VALUES
         ('reader','story',$1,'{}','{}',1,1)",
    )
    .bind(raw)
    .execute(&mut *tx)
    .await
    .unwrap();
    let queue = include_str!("../migrations/0035_reading_review_sources.sql");
    let repair = include_str!("../migrations/0044_review_reading_sources.sql")
        .replace("public.", &format!("{schema}."));
    sqlx::raw_sql(queue).execute(&mut *tx).await.unwrap();
    sqlx::raw_sql(&repair).execute(&mut *tx).await.unwrap();
    sqlx::query(
        "UPDATE review_reading_sources SET next_sentence=1, blocked=true,
         available_at=700 WHERE document_id='story'",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    // Simulate a preview that still calls the old, unsafe jsonb cast.
    let old = format!(
        "CREATE OR REPLACE FUNCTION {schema}.enqueue_reading_review_source()
         RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN PERFORM NEW.document::jsonb; RETURN NULL; END $$;"
    );
    sqlx::raw_sql(&old).execute(&mut *tx).await.unwrap();
    sqlx::raw_sql(&repair).execute(&mut *tx).await.unwrap();
    sqlx::query(
        "INSERT INTO reading_documents VALUES
         ('reader','story2',$1,'{}','{}',1,1)",
    )
    .bind(raw)
    .execute(&mut *tx)
    .await
    .unwrap();
    let rows: Vec<(String, i32, i32, bool, i64)> = sqlx::query_as(
        "SELECT document, total_sentences, next_sentence, blocked, available_at
         FROM review_reading_sources q JOIN reading_documents d
         ON q.document_id=d.id AND q.user_id=d.user_id
         ORDER BY q.document_id",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![(raw.into(), 1, 1, true, 700), (raw.into(), 1, 0, false, 0),]
    );
    tx.rollback().await.unwrap();
}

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
        "id": uuid::Uuid::new_v4().to_string(),
        "title": format!("{}\0", "x".repeat(511)),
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
         "sentences": [
            { "text": "猫が歩く。", "startMs": 0, "endMs": 1500 },
            { "text": format!("a\u{0}b{}", "x".repeat(3997)) },
            { "text": "三\\u0000\u{1}\0四" }
         ]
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
    assert_eq!(list[0].source, saved.document.source);
    assert_eq!(list[0].origin.as_deref(), Some("device-capture"));
    assert_eq!(list[0].preview, "猫が歩く。");
    assert_eq!(list[0].progress.last_read_at_ms, Some(2000));
    assert_eq!(list[0].version, 2);
    assert_eq!(list[0].progress.audio_ms, 800);
    assert_eq!(list[0].progress.bookmarks, vec![0]);

    assert!(second_device
        .reading_summary(&other, &id)
        .await
        .unwrap()
        .is_none());
    let snapshot = list[0].clone();
    let mut one = snapshot.progress.clone();
    one.sentence = 1;
    let mut two = one.clone();
    two.audio_ms += 1;
    let (a, b) = tokio::join!(
        store.reading_checkpoint(&user, snapshot.clone(), one),
        second_device.reading_checkpoint(&user, snapshot, two),
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_ne!(a.is_some(), b.is_some());
    let winner = a.or(b).unwrap();
    assert_eq!(winner.version, 3);
    assert!(winner.preview.starts_with("a\u{0}b"));
    assert_eq!(winner.preview.chars().count(), 240);
    let mut next = winner.progress.clone();
    next.audio_ms = 901;
    let synced = store
        .reading_checkpoint(&user, winner, next)
        .await
        .unwrap()
        .unwrap();
    let full = second_device
        .reading_get(&user, &id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(full.version, 4);
    assert_eq!(full.progress, synced.progress);
    assert_eq!(full.document, saved.document);
    let summary = second_device.reading_summary(&user, &id).await.unwrap();
    assert_eq!(
        serde_json::to_value(summary.unwrap()).unwrap(),
        serde_json::to_value(full.summary()).unwrap()
    );

    let mut position = full.progress.clone();
    position.sentence = 2;
    let third = store
        .reading_checkpoint(&user, full.summary(), position)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(third.preview, "三\\u0000\u{1}\0四");
    let reread = store.reading_summary(&user, &id).await.unwrap().unwrap();
    assert_eq!(reread.preview, third.preview);

    // The worker also reads the document through a bounded SQL slice.
    // Only its derived job may normalize NULs for the jsonb indexes.
    store
        .put_setting(&user, "saviBackgroundReview", true.into(), 2)
        .await
        .unwrap();
    assert!(store.review_ingest_reading(3).await.unwrap());
    let jobs: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM review_analysis_jobs WHERE user_id=$1
         ORDER BY episode_id",
    )
    .bind(&user)
    .fetch_all(&mut connection)
    .await
    .unwrap();
    assert_eq!(jobs.len(), 3);
    let job: serde_json::Value = serde_json::from_str(&jobs[2]).unwrap();
    assert_eq!(job["line"]["lineText"], "三\\u0000\u{1} 四");
    assert!(job["line"]["context"][1]
        .as_str()
        .unwrap()
        .starts_with("a b"));
    let reopened = store.reading_get(&user, &id).await.unwrap().unwrap();
    assert_eq!(reopened.document, saved.document);
    assert_eq!(reopened.progress, third.progress);
    let cursor: i32 = sqlx::query_scalar(
        "SELECT next_sentence FROM review_reading_sources
         WHERE user_id=$1 AND document_id=$2",
    )
    .bind(&user)
    .bind(&id)
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(cursor, 3);
}
