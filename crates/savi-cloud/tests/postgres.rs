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

    // (streams grew a third element — review events — in SV-20; this gated
    // test only compiles when run with --features postgres, so the drift went
    // unnoticed until SV-30 ran it again.)
    let (encs, acts, revs) = store.streams(&user, "ja").await.unwrap();
    assert_eq!(encs.len(), 3);
    assert_eq!(acts.len(), 2);
    assert!(revs.is_empty(), "this batch carried no review events");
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

#[tokio::test]
async fn simulation_put_batches_a_thousand_gains_on_real_postgres() {
    use savi_cloud::store::{ShowSimulationRow, SimGainRow};

    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres simulation test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());

    // A field-sized gain set. Row-by-row this was one network round trip per
    // lemma (the pooler workaround disables the statement cache), which turned
    // a simulate call into minutes; the UNNEST batch must land it in a handful
    // of statements.
    let gains: Vec<SimGainRow> = (0..1200)
        .map(|i| SimGainRow {
            lemma: format!("palabra{i:04}"),
            end_stability_days: 21.0 + (i % 40) as f64,
            band: if i % 7 == 0 { None } else { Some((i % 20) as i32 + 1) },
            supersense: if i % 3 == 0 { None } else { Some("noun.act".into()) },
        })
        .collect();
    let row = ShowSimulationRow {
        id: uuid::Uuid::new_v4().to_string(),
        lang: "es".into(),
        tmdb_id: 999_001,
        season_number: 1,
        title: "Prueba".into(),
        poster_url: None,
        rating: Some(7.5),
        episode_count: 13,
        total_runtime_minutes: 409.0,
        known_ratio: 0.85,
        gain_per_hour: 1200.0 / (409.0 / 60.0),
        gained_count: 1200,
        seeded_count: 3000,
        words_per_minute: 189.0,
        speaking_ms: 10_000_000,
        token_count: 55_000,
        reviews_per_day: 158.0,
        view_minutes_per_day: 60.0,
        watch_glossed: true,
        sim_days: 7,
        created_at_ms: 1_785_000_000_000,
    };

    let started = std::time::Instant::now();
    store
        .simulation_put(&user, row.clone(), &["Comedy".into(), "Drama".into()], &gains)
        .await
        .unwrap();
    eprintln!("simulation_put(1200 gains) took {:?}", started.elapsed());

    let (got, genres, got_gains) = store.simulation_get(&user, &row.id).await.unwrap().unwrap();
    assert_eq!(got.seeded_count, 3000, "0009's column persists");
    assert_eq!(got.watch_glossed, true);
    assert_eq!(genres, vec!["Comedy".to_string(), "Drama".to_string()]);
    assert_eq!(got_gains.len(), 1200);
    assert_eq!(got_gains[0].lemma, "palabra0000", "gains come back lemma-sorted");
    assert!(got_gains.iter().any(|g| g.band.is_none()), "NULL bands survive the batch");
    assert!(got_gains.iter().any(|g| g.supersense.is_none()), "NULL supersenses too");

    // Replace-on-rerun still holds through the batched path.
    let rerun = ShowSimulationRow { id: uuid::Uuid::new_v4().to_string(), ..row.clone() };
    store.simulation_put(&user, rerun.clone(), &[], &gains[..3]).await.unwrap();
    assert!(store.simulation_get(&user, &row.id).await.unwrap().is_none(), "old row gone");
    let list = store.simulations(&user, "es").await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].0.id, rerun.id);

    // Leave the shared DB tidy.
    store.simulation_delete(&user, &rerun.id).await.unwrap();
}

#[tokio::test]
async fn session_speech_stats_roundtrip_on_real_postgres() {
    // 0011's columns: ingest a session WITH speech stats and one without;
    // both must come back exactly, NULLs staying NULL.
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    use savi_core::engagement::{ActivityKind, EngagementSession, GlossMode};

    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let base = 1_785_000_000_000i64;
    let mut with_stats = EngagementSession::new(ActivityKind::Watch, "es", 120_000, None);
    with_stats.started_at_ms = base;
    with_stats.ended_at_ms = base + 120_000;
    with_stats.speaking_ms = Some(80_000);
    with_stats.spoken_token_count = Some(200);
    with_stats.gloss_mode = Some(GlossMode::Glossed);
    let mut legacy = EngagementSession::new(ActivityKind::Relisten, "es", 60_000, None);
    legacy.started_at_ms = base + 200_000;
    legacy.ended_at_ms = base + 260_000;

    let batch = EventBatch { sessions: vec![with_stats.clone(), legacy], ..Default::default() };
    assert_eq!(store.ingest(&user, batch).await.unwrap().stored, 2);

    let rows = store.sessions(&user, Some("es"), base - 1, base + 1_000_000).await.unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].speaking_ms, Some(80_000));
    assert_eq!(rows[0].spoken_token_count, Some(200));
    assert_eq!(rows[0].gloss_mode, Some(GlossMode::Glossed));
    assert_eq!((rows[1].speaking_ms, rows[1].gloss_mode), (None, None), "NULL stays NULL");
}
