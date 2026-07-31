//! Integration test against a REAL Postgres (Supabase). Compiled only with
//! `--features postgres`, and skipped at runtime unless `DATABASE_URL` is set,
//! so it never blocks the default suite.
//!
//! Run it once Supabase is provisioned:
//!   DATABASE_URL=postgres://... \
//!     cargo test -p savi-cloud --features postgres --test postgres -- --nocapture
#![cfg(feature = "postgres")]

use savi_cloud::store::{PgStore, Store};
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::sync::EventBatch;

async fn connect() -> Option<PgStore> {
    let url = std::env::var("DATABASE_URL").ok().filter(|u| !u.is_empty())?;
    let store = PgStore::connect(&url).await.expect("connect to DATABASE_URL");
    store.migrate().await.expect("apply migrations");
    Some(store)
}

#[tokio::test]
async fn ingest_pull_streams_roundtrip_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };

    // Unique per run so repeated runs (and a shared DB) don't interfere.
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    // A MULTI-ROW batch: same-SQL inserts in one transaction — the production
    // push shape, and the case that would self-collide if prepared statements
    // weren't handled.
    let encounters = vec![
        TokenEncounter::new("ja", "黙秘", None),
        TokenEncounter::new("ja", "容疑者", None),
        TokenEncounter::new("ja", "承認", None),
    ];
    let actions = vec![
        LearningAction::flagged("ja", "弊社", None),
        LearningAction::marked_known("ja", "取締役"),
    ];
    let batch = EventBatch { encounters, actions, ..Default::default() };

    let r1 = store.ingest(&user, batch.clone()).await.unwrap();
    assert_eq!(r1.stored, 5, "first ingest stores every row");
    let r2 = store.ingest(&user, batch).await.unwrap();
    assert_eq!(r2.stored, 0, "replay is idempotent on the client UUID");
    assert!(r2.max_seq >= r1.max_seq);

    let (encs, acts) = store.streams(&user, "ja").await.unwrap();
    assert_eq!(encs.len(), 3);
    assert_eq!(acts.len(), 2);
}

/// SV-16 Part B: settings decompose into typed scalar rows and reassemble on
/// read, with atomic top-key-level LWW — all through the real Postgres SQL.
#[tokio::test]
async fn settings_decompose_roundtrip_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres settings test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let v = serde_json::json!({ "enabled": true, "vaultPath": "Learning/Savi", "vaultFolderId": null });

    let row = store.put_setting(&user, "audioSync", v.clone(), 1000).await.unwrap();
    assert_eq!(row.value, v, "put returns the reassembled object");
    assert_eq!(row.version, 1);
    assert_eq!(row.updated_at_ms, 1000);

    // GET reassembles the identical object from the leaf rows.
    let all = store.settings(&user).await.unwrap();
    assert_eq!(all["audioSync"].value, v);

    // A stale write is rejected atomically — returns the winner, no version bump.
    let stale =
        store.put_setting(&user, "audioSync", serde_json::json!({ "enabled": false }), 500).await.unwrap();
    assert_eq!(stale.value, v, "stale write must not apply");
    assert_eq!(stale.version, 1);

    // A newer write that drops a field removes that leaf; version bumps.
    let v2 = serde_json::json!({ "enabled": false });
    let row2 = store.put_setting(&user, "audioSync", v2.clone(), 2000).await.unwrap();
    assert_eq!(row2.value, v2);
    assert_eq!(row2.version, 2);
    assert_eq!(store.settings(&user).await.unwrap()["audioSync"].value, v2);
}
