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
    let batch = EventBatch { encounters, actions };

    let r1 = store.ingest(&user, batch.clone()).await.unwrap();
    assert_eq!(r1.stored, 5, "first ingest stores every row");
    let r2 = store.ingest(&user, batch).await.unwrap();
    assert_eq!(r2.stored, 0, "replay is idempotent on the client UUID");
    assert!(r2.max_seq >= r1.max_seq);

    let pulled = store.pull(&user, 0).await.unwrap();
    assert_eq!(pulled.encounters.len(), 3);
    assert_eq!(pulled.actions.len(), 2);
    assert!(pulled.cursor > 0);
    assert!(pulled.encounters.iter().all(|s| s.seq > 0), "rows carry a server seq");
    // Re-pull from the cursor: nothing new.
    assert!(store.pull(&user, pulled.cursor).await.unwrap().encounters.is_empty());

    let (encs, acts) = store.streams(&user, "ja").await.unwrap();
    assert_eq!(encs.len(), 3);
    assert_eq!(acts.len(), 2);
}
