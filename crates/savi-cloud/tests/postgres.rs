//! Integration test against a REAL Postgres (Supabase). Compiled only with
//! `--features postgres`, and skipped at runtime unless `DATABASE_URL` is set,
//! so it never blocks the default suite.
//!
//! Run it once Supabase is provisioned:
//!   DATABASE_URL=postgres://... \
//!     cargo test -p savi-cloud --features postgres --test postgres --
//!     --nocapture
#![cfg(feature = "postgres")]

use savi_cloud::store::{
    ApiKeyRow, ChatSessionRow, ChatTurnUpdate, ChatWrite, KeyCaps, PgStore,
    Store,
};
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::sync::EventBatch;

/// ONE connection per test, not the production pool of five.
///
/// `#[tokio::test]` gives every test its own runtime, so a shared pool is not
/// available (its background tasks would die with the first runtime to finish)
/// — each test connects for itself. At five apiece, eight tests in parallel ask
/// for forty clients against the pooler's cap of fifteen, and the ones that
/// lose fail with errors about whatever they were doing rather than about
/// connections. That happened the moment this file reached eight tests, and it
/// reads exactly like three unrelated regressions.
async fn connect() -> Option<PgStore> {
    let url = std::env::var("DATABASE_URL")
        .ok()
        .filter(|u| !u.is_empty())?;
    let store = PgStore::connect_for_tests(&url)
        .await
        .expect("connect to DATABASE_URL");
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
    let batch = EventBatch {
        encounters,
        actions,
        ..Default::default()
    };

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
    let v = serde_json::json!({ "enabled": true,
         "vaultPath": "Learning/Savi",
         "vaultFolderId": null });

    let row = store
        .put_setting(&user, "audioSync", v.clone(), 1000)
        .await
        .unwrap();
    assert_eq!(row.value, v, "put returns the reassembled object");
    assert_eq!(row.version, 1);
    assert_eq!(row.updated_at_ms, 1000);

    // GET reassembles the identical object from the leaf rows.
    let all = store.settings(&user).await.unwrap();
    assert_eq!(all["audioSync"].value, v);

    // A stale write is rejected atomically — returns the winner, no version
    // bump.
    let stale = store
        .put_setting(
            &user,
            "audioSync",
            serde_json::json!({ "enabled": false }),
            500,
        )
        .await
        .unwrap();
    assert_eq!(stale.value, v, "stale write must not apply");
    assert_eq!(stale.version, 1);

    // A newer write that drops a field removes that leaf; version bumps.
    let v2 = serde_json::json!({ "enabled": false });
    let row2 = store
        .put_setting(&user, "audioSync", v2.clone(), 2000)
        .await
        .unwrap();
    assert_eq!(row2.value, v2);
    assert_eq!(row2.version, 2);
    assert_eq!(store.settings(&user).await.unwrap()["audioSync"].value, v2);
}

/// Resume points: the LWW rule lives in the upsert's conflict `WHERE`, so it
/// has to be exercised against the real SQL, not just the in-memory store.
#[tokio::test]
async fn playback_position_lww_on_real_postgres() {
    use savi_cloud::store::PlaybackPositionRow;

    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping Postgres playback-position test"
        );
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let key =
        "3b0e1a1f6d3cc2c5f4c1bb0e3ea3d1f9d3f9d2a7c3d4e5f60718293a4b5c6d7e";
    assert_eq!(store.playback_position(&user, key).await.unwrap(), None);

    let first = PlaybackPositionRow {
        position_ms: 90_000,
        duration_ms: Some(600_000),
        updated_at_ms: 2000,
    };
    assert_eq!(
        store
            .put_playback_position(&user, key, first.clone())
            .await
            .unwrap(),
        first
    );

    // A stale write is ignored and the winner comes back.
    let stale = PlaybackPositionRow {
        position_ms: 1000,
        duration_ms: None,
        updated_at_ms: 1000,
    };
    assert_eq!(
        store
            .put_playback_position(&user, key, stale)
            .await
            .unwrap(),
        first
    );

    // A tie accepts.
    let tie = PlaybackPositionRow {
        position_ms: 95_000,
        duration_ms: None,
        updated_at_ms: 2000,
    };
    assert_eq!(
        store
            .put_playback_position(&user, key, tie.clone())
            .await
            .unwrap(),
        tie
    );
    assert_eq!(
        store.playback_position(&user, key).await.unwrap(),
        Some(tie)
    );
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
            band: if i % 7 == 0 {
                None
            } else {
                Some((i % 20) as i32 + 1)
            },
            supersense: if i % 3 == 0 {
                None
            } else {
                Some("noun.act".into())
            },
        })
        .collect();
    let row = ShowSimulationRow {
        id: uuid::Uuid::new_v4().to_string(),
        lang: "es".into(),
        tmdb_id: 999_001,
        media_type: "tv".into(),
        season_number: Some(1),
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
        .simulation_put(
            &user,
            row.clone(),
            &["Comedy".into(), "Drama".into()],
            &gains,
        )
        .await
        .unwrap();
    eprintln!("simulation_put(1200 gains) took {:?}", started.elapsed());

    let (got, genres, got_gains) =
        store.simulation_get(&user, &row.id).await.unwrap().unwrap();
    assert_eq!(got.seeded_count, 3000, "0009's column persists");
    assert_eq!(got.watch_glossed, true);
    assert_eq!(genres, vec!["Comedy".to_string(), "Drama".to_string()]);
    assert_eq!(got_gains.len(), 1200);
    assert_eq!(
        got_gains[0].lemma, "palabra0000",
        "gains come back lemma-sorted"
    );
    assert!(
        got_gains.iter().any(|g| g.band.is_none()),
        "NULL bands survive the batch"
    );
    assert!(
        got_gains.iter().any(|g| g.supersense.is_none()),
        "NULL supersenses too"
    );

    // Replace-on-rerun still holds through the batched path.
    let rerun = ShowSimulationRow {
        id: uuid::Uuid::new_v4().to_string(),
        ..row.clone()
    };
    store
        .simulation_put(&user, rerun.clone(), &[], &gains[..3])
        .await
        .unwrap();
    assert!(
        store
            .simulation_get(&user, &row.id)
            .await
            .unwrap()
            .is_none(),
        "old row gone"
    );
    let list = store.simulations(&user, "es").await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].0.id, rerun.id);

    // Leave the shared DB tidy.
    store.simulation_delete(&user, &rerun.id).await.unwrap();
}

/// Migration 0020 (SV-48): `media_type` backfills `'tv'` on rows written the
/// old way, and a film's `season_number` is NULL — collapsed onto one
/// identity via `COALESCE(season_number, -1)` in the unique index, mirrored
/// in-memory by `unwrap_or(-1)` in `store.rs`'s `simulation_put`. Only real
/// Postgres can show the index actually enforces this: the in-memory suite's
/// `Vec`-scan identity check can express the same rule but can't prove NULL
/// comparison in SQL behaves as COALESCE expects.
#[tokio::test]
async fn migration_0020_backfills_tv_and_keys_movies_without_a_season() {
    use savi_cloud::store::ShowSimulationRow;

    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping migration 0020 Postgres test");
        return;
    };
    let user = format!("it-media-{}", uuid::Uuid::new_v4());
    const TMDB_ID: i64 = 999_048;

    let sim_row =
        |id: &str, season: Option<i32>, media_type: &str| ShowSimulationRow {
            id: id.into(),
            lang: "es".into(),
            tmdb_id: TMDB_ID,
            media_type: media_type.into(),
            season_number: season,
            title: "Prueba SV-48".into(),
            poster_url: None,
            rating: Some(7.0),
            episode_count: 1,
            total_runtime_minutes: 100.0,
            known_ratio: 0.8,
            gain_per_hour: 1.0,
            gained_count: 1,
            seeded_count: 1,
            words_per_minute: 150.0,
            speaking_ms: 60_000,
            token_count: 200,
            reviews_per_day: 20.0,
            view_minutes_per_day: 30.0,
            watch_glossed: true,
            sim_days: 5,
            created_at_ms: 1_785_000_000_000,
        };

    // A row written as a series reads back as 'tv'.
    let tv = sim_row("tv-id", Some(1), "tv");
    store.simulation_put(&user, tv, &[], &[]).await.unwrap();
    let got = store.simulation_get(&user, "tv-id").await.unwrap().unwrap();
    assert_eq!(got.0.media_type, "tv");
    assert_eq!(got.0.season_number, Some(1));

    // Two runs of the same FILM collapse to one row — the COALESCE index.
    let m1 = sim_row("movie-1", None, "movie");
    let m2 = sim_row("movie-2", None, "movie"); // same user/lang/tmdb/glossed
    store.simulation_put(&user, m1, &[], &[]).await.unwrap();
    store.simulation_put(&user, m2, &[], &[]).await.unwrap();
    let all = store.simulations(&user, "es").await.unwrap();
    let films: Vec<_> = all
        .iter()
        .filter(|(r, _)| r.media_type == "movie")
        .collect();
    assert_eq!(
        films.len(),
        1,
        "re-running a film must REPLACE, not duplicate"
    );
    assert_eq!(films[0].0.id, "movie-2");

    // A film and a series sharing a tmdb_id do NOT collide, but a series
    // sharing the FULL tuple with `tv-id` above still replaces it.
    let same_id_tv = sim_row("tv-same", Some(1), "tv");
    store
        .simulation_put(&user, same_id_tv, &[], &[])
        .await
        .unwrap();
    let all = store.simulations(&user, "es").await.unwrap();
    assert_eq!(all.len(), 2, "media_type is part of the identity");

    // Leave the shared DB tidy.
    for (row, _) in all {
        store.simulation_delete(&user, &row.id).await.unwrap();
    }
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
    let mut with_stats =
        EngagementSession::new(ActivityKind::Watch, "es", 120_000, None);
    with_stats.started_at_ms = base;
    with_stats.ended_at_ms = base + 120_000;
    with_stats.speaking_ms = Some(80_000);
    with_stats.spoken_token_count = Some(200);
    with_stats.gloss_mode = Some(GlossMode::Glossed);
    let mut legacy =
        EngagementSession::new(ActivityKind::Relisten, "es", 60_000, None);
    legacy.started_at_ms = base + 200_000;
    legacy.ended_at_ms = base + 260_000;

    let batch = EventBatch {
        sessions: vec![with_stats.clone(), legacy],
        ..Default::default()
    };
    assert_eq!(store.ingest(&user, batch).await.unwrap().stored, 2);

    let rows = store
        .sessions(&user, Some("es"), base - 1, base + 1_000_000)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].speaking_ms, Some(80_000));
    assert_eq!(rows[0].spoken_token_count, Some(200));
    assert_eq!(rows[0].gloss_mode, Some(GlossMode::Glossed));
    assert_eq!(
        (rows[1].speaking_ms, rows[1].gloss_mode),
        (None, None),
        "NULL stays NULL"
    );
}

/// The normalized `lemma_state` round trip, against real Postgres (SV-26).
///
/// Migration 0015 decomposes a fold across five tables on write and stitches it
/// back on read. Nothing else covers that SQL: the in-memory suite stores
/// `LemmaRow` directly, and the HTTP-level e2e suite additionally needs an
/// HS256 `SUPABASE_JWT_URL` that this deployment does not configure (it uses
/// JWKS/ES256), so it always skips. This needs only DATABASE_URL, because the
/// thing under test is the SQL, not the auth path.
#[tokio::test]
async fn lemma_state_round_trips_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping lemma_state Postgres test");
        return;
    };
    let user = format!("it-lemma-{}", uuid::Uuid::new_v4());
    let version = savi_cloud::lemma_state::PROJECTION_VERSION;

    // Absent until something is written.
    assert!(store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .is_none());

    // A projection exercising every child table: two directions of cards with
    // distinct senses, several forms, and both day sets.
    let mut cards = std::collections::HashMap::new();
    let mut comprehension = savi_core::review::LemmaCards::default();
    comprehension.senses.insert(
        "to know".into(),
        savi_core::review::PairState {
            stability: 12.5,
            difficulty: 6.25,
            anchor_ms: 1_753_189_200_000,
            reviews: 3,
        },
    );
    comprehension.exposure.insert("to know".into(), 7);
    comprehension
        .labels
        .insert("to know".into(), "to know".into());
    cards.insert(savi_core::review::Direction::Comprehension, comprehension);

    let mut production = savi_core::review::LemmaCards::default();
    production.senses.insert(
        "saber".into(),
        savi_core::review::PairState {
            stability: 1.0,
            difficulty: 5.0,
            anchor_ms: 1_753_189_300_000,
            reviews: 0,
        },
    );
    production.exposure.insert("saber".into(), 1);
    // No label for this sense — the column is nullable on purpose.
    cards.insert(savi_core::review::Direction::Production, production);

    // Two lines sharing ONE surface — precisely the write the pre-0017 primary
    // key (user_id, lang, lemma, surface) rejected. Only real Postgres can fail
    // this: the in-memory store has no such constraint, and in production the
    // symptom is a swallowed `lemma_state_save` error plus a full fold on every
    // subsequent read, which looks like slowness rather than breakage.
    let mut encountered_as = vec![
        savi_core::review::EncounterRef {
            surface: "sabía".into(),
            source: Some("episode:1:line:2".into()),
            at_ms: 1_753_189_200_000,
        },
        savi_core::review::EncounterRef {
            surface: "sabía".into(),
            source: Some("episode:1:line:88".into()),
            at_ms: 1_753_189_100_000,
        },
        savi_core::review::EncounterRef {
            surface: "sabes".into(),
            source: None, // nullable source
            at_ms: 1_753_100_000_000,
        },
    ];
    // Past `position` 9, so an ordering that sorted as text rather than as a
    // number ("10" before "2") could not pass by accident.
    for i in 0..9i64 {
        encountered_as.push(savi_core::review::EncounterRef {
            surface: format!("supiera{i}"),
            source: Some(format!("episode:2:line:{i}")),
            at_ms: 1_753_000_000_000 + i,
        });
    }

    let row = savi_cloud::lemma_state::LemmaRow {
        lemma: "saber".into(),
        cards,
        surface_upper: 2,
        surface_total: 9,
        encountered_as,
        review_days: vec![20_291, 20_293],
        agg: savi_core::vocab::LemmaAgg {
            knowledge_bucket: None,
            exposures: 9,
            exposure_days: [20_290i64, 20_291, 20_295].into_iter().collect(),
            first_seen_ms: Some(1_753_000_000_000),
            last_seen_ms: 1_753_189_200_000,
            latest_known_at: None, // stays absent, not 0
            latest_box_at: Some(1_753_189_100_000),
            bucket_since_ms: Some(1_753_189_100_000),
        },
        // Mature now, since a specific instant (migration 0016).
        maturity: Some((true, 1_753_150_000_000)),
        // Tapped in two scenes (migration 0033).
        scene_lapses: vec!["scene-a".into(), "scene-b".into()],
    };
    let saved = savi_cloud::store::PersistedProjection {
        rows: vec![row.clone()],
        folded_through_seq: 4242,
        folded_rows: 17,
        max_occurred_at_ms: 1_753_189_200_000,
    };
    store
        .lemma_state_save(&user, "es", &saved, version)
        .await
        .unwrap();

    let loaded = store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .expect("saved");
    assert_eq!(loaded.folded_through_seq, 4242);
    assert_eq!(loaded.folded_rows, 17);
    assert_eq!(loaded.max_occurred_at_ms, 1_753_189_200_000);
    assert_eq!(loaded.rows.len(), 1);

    let got = &loaded.rows[0];
    assert_eq!(got.lemma, "saber");
    assert_eq!((got.surface_upper, got.surface_total), (2, 9));
    // Ref ORDER is meaning, not decoration — it drives prompt rotation, and
    // `position` is the only thing that carries it (two refs can share both a
    // surface and an instant).
    assert_eq!(
        got.encountered_as, row.encountered_as,
        "every ref, in order, including the two lines sharing one surface"
    );
    assert_eq!(
        got.encountered_as[2].source, None,
        "a null source must stay None"
    );
    assert_eq!(got.review_days, vec![20_291, 20_293]);
    assert_eq!(
        got.scene_lapses, row.scene_lapses,
        "the one-lapse-per-scene cap must survive a restore"
    );
    assert_eq!(got.agg.exposures, 9);
    assert_eq!(got.agg.exposure_days, row.agg.exposure_days);
    assert_eq!(got.agg.first_seen_ms, Some(1_753_000_000_000));
    assert_eq!(
        got.agg.latest_known_at, None,
        "absent must not come back as 0"
    );
    assert_eq!(got.agg.latest_box_at, Some(1_753_189_100_000));
    // Migration 0016. These are the columns a cold instance cannot re-derive:
    // a bucket transition is knowable only during the fold that produced it,
    // so if they do not survive the round trip the Words tab reports zero
    // progress in every window with nothing in the response to say why.
    assert_eq!(got.agg.bucket_since_ms, Some(1_753_189_100_000));
    assert_eq!(got.maturity, Some((true, 1_753_150_000_000)));

    let comp = &got.cards[&savi_core::review::Direction::Comprehension];
    assert_eq!(comp.senses["to know"].stability, 12.5);
    assert_eq!(comp.senses["to know"].reviews, 3);
    assert_eq!(comp.exposure["to know"], 7);
    assert_eq!(comp.labels["to know"], "to know");
    let prod = &got.cards[&savi_core::review::Direction::Production];
    assert!(
        prod.labels.is_empty(),
        "a sense with no label must not invent one"
    );

    // A newer rule set must not serve rows folded under the old one.
    assert!(store
        .lemma_state_load(&user, "es", version + 1)
        .await
        .unwrap()
        .is_none());

    // A re-save REPLACES rather than accumulating.
    store
        .lemma_state_save(&user, "es", &saved, version)
        .await
        .unwrap();
    let again = store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        again.rows.len(),
        1,
        "a second save must replace, not duplicate"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
    assert!(store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .is_none());
}

/// The warm read's watermark probe, against real Postgres (SV-26).
///
/// Two things here can only fail against the real thing:
///
/// 1. **`.persistent(false)`.** This is the one query in the codebase that
///    deliberately skips `deallocate_all` — the whole point is to cost ONE
///    round trip, and a slate-clearing trip first would double that. It gets
///    away with it by using the unnamed prepared statement, which cannot
///    collide across the pooler's multiplexed backends. If that reasoning is
///    wrong, it fails as `sqlx_s_N already exists` HERE and nowhere else.
/// 2. **The SQL itself.** `GREATEST` over three scalar subqueries returns NULL
///    if any is NULL in some engines' semantics; the in-memory store cannot
///    show that, and the failure mode is a probe that never matches, so every
///    warm read silently falls back to the slow path with nothing to say so.
#[tokio::test]
async fn the_event_watermark_probe_agrees_with_a_full_fetch_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping watermark probe Postgres test"
        );
        return;
    };
    let user = format!("it-watermark-{}", uuid::Uuid::new_v4());

    // Empty: no rows at all must read as `None`, not seq 0 — which is a real
    // row, and would make the probe agree with a watermark nobody set.
    assert_eq!(store.event_watermark(&user, "es").await.unwrap(), (None, 0));

    let batch = EventBatch {
        encounters: vec![
            TokenEncounter::new("es", "perro", None),
            TokenEncounter::new("es", "nube", None),
        ],
        actions: vec![LearningAction::marked_known("es", "saber")],
        ..Default::default()
    };
    store.ingest(&user, batch).await.unwrap();
    // Another language, to prove the probe is scoped: it must not see these.
    store
        .ingest(
            &user,
            EventBatch {
                encounters: vec![TokenEncounter::new("ja", "猫", None)],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    // The probe must agree EXACTLY with what the fetch path would compute —
    // they are compared against each other in `projections()`, so a discrepancy
    // is not a slow path, it is a fold that never revalidates.
    let full = store.streams_since(&user, "es", i64::MIN).await.unwrap();
    let (max_seq, total_rows) =
        store.event_watermark(&user, "es").await.unwrap();
    assert_eq!(
        total_rows, 3,
        "three es rows, and the ja row is not one of them"
    );
    assert_eq!(
        total_rows, full.total_rows,
        "probe and fetch must count the same rows"
    );
    assert_eq!(
        max_seq,
        Some(full.max_seq),
        "probe and fetch must agree on the watermark"
    );

    // Called repeatedly on pooled connections — the prepared-statement case.
    for _ in 0..5 {
        assert_eq!(
            store.event_watermark(&user, "es").await.unwrap(),
            (max_seq, total_rows)
        );
    }

    store.purge_user_events_and_projection(&user).await.unwrap();
}

/// All three maturity states through real Postgres (migration 0016).
///
/// The edge is stored as TWO nullable columns — `mature_since_ms` and
/// `de_matured_at_ms` — which are mutually exclusive, plus the both-NULL case
/// for a word that has never matured. Three states, three column patterns, and
/// only real SQL can show that NULL comes back as `None` rather than 0: an
/// entry instant of 0 reads as "entered at the epoch", which silently means
/// "never a gain" for every window forever.
#[tokio::test]
async fn every_maturity_state_round_trips_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping maturity-state Postgres test");
        return;
    };
    let user = format!("it-maturity-{}", uuid::Uuid::new_v4());
    let version = savi_cloud::lemma_state::PROJECTION_VERSION;

    let row = |lemma: &str, maturity, bucket_since| {
        savi_cloud::lemma_state::LemmaRow {
            lemma: lemma.into(),
            cards: Default::default(),
            surface_upper: 0,
            surface_total: 1,
            encountered_as: Vec::new(),
            review_days: Vec::new(),
            agg: savi_core::vocab::LemmaAgg {
                knowledge_bucket: None,
                exposures: 1,
                exposure_days: Default::default(),
                first_seen_ms: Some(1_753_000_000_000),
                last_seen_ms: 1_753_000_000_000,
                latest_known_at: None,
                latest_box_at: None,
                bucket_since_ms: bucket_since,
            },
            maturity,
            scene_lapses: Vec::new(),
        }
    };
    let saved = savi_cloud::store::PersistedProjection {
        rows: vec![
            row(
                "mature",
                Some((true, 1_753_100_000_000)),
                Some(1_753_000_000_000),
            ),
            row(
                "lapsed",
                Some((false, 1_753_200_000_000)),
                Some(1_753_000_000_000),
            ),
            row("never", None, None),
        ],
        folded_through_seq: 1,
        folded_rows: 3,
        max_occurred_at_ms: 1_753_200_000_000,
    };
    store
        .lemma_state_save(&user, "es", &saved, version)
        .await
        .unwrap();

    let loaded = store
        .lemma_state_load(&user, "es", version)
        .await
        .unwrap()
        .expect("saved");
    let by_lemma: std::collections::HashMap<_, _> =
        loaded.rows.iter().map(|r| (r.lemma.as_str(), r)).collect();

    assert_eq!(by_lemma["mature"].maturity, Some((true, 1_753_100_000_000)));
    assert_eq!(
        by_lemma["lapsed"].maturity,
        Some((false, 1_753_200_000_000))
    );
    assert_eq!(
        by_lemma["never"].maturity, None,
        "never mature is not the same as mature at 0"
    );
    assert_eq!(
        by_lemma["never"].agg.bucket_since_ms, None,
        "an absent entry instant must not decode as the epoch"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

/// The engagement stats GROUP BY, against real Postgres (SV-26).
///
/// This existed only in `postgres_e2e.rs`, which additionally requires an HS256
/// `SUPABASE_JWT_URL` that this deployment does not configure — so it always
/// skipped, and a decode panic reached the founder instead: `SUM(bigint)`
/// yields NUMERIC in Postgres, and decoding NUMERIC as i64 blows up. A test
/// gated on more than it needs is a test that does not run.
#[tokio::test]
async fn engagement_rollup_decodes_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping engagement rollup Postgres test"
        );
        return;
    };
    let user = format!("it-eng-{}", uuid::Uuid::new_v4());
    const T0: i64 = 1_753_189_200_000; // a 15-minute boundary
    const BUCKET_MS: i64 = 900_000;

    let session =
        |source: &str, at: i64, engaged: i64, speech: Option<(i64, i64)>| {
            let mut s = savi_core::engagement::EngagementSession::new(
                savi_core::engagement::ActivityKind::Watch,
                "es",
                engaged,
                Some(source.to_string()),
            );
            s.started_at_ms = at;
            s.ended_at_ms = at + engaged;
            if let Some((ms, tokens)) = speech {
                s.speaking_ms = Some(ms);
                s.spoken_token_count = Some(tokens);
            }
            s
        };

    store
        .ingest(
            &user,
            EventBatch {
                sessions: vec![
                    // Same bucket AND source → must merge.
                    session("watch:ep1", T0, 60_000, Some((30_000, 90))),
                    session(
                        "watch:ep1",
                        T0 + 120_000,
                        30_000,
                        Some((20_000, 60)),
                    ),
                    // Same bucket, different source → must NOT merge.
                    session("watch:ep2", T0 + 180_000, 15_000, None),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    // The decode itself is the regression: this panicked before the ::bigint
    // casts.
    let rolled = store
        .sessions_rolled_up(&user, Some("es"), T0, T0 + BUCKET_MS, BUCKET_MS)
        .await
        .unwrap();

    assert_eq!(
        rolled.len(),
        2,
        "two sources in one bucket stay separable: {rolled:?}"
    );
    let total: i64 = rolled.iter().map(|s| s.engaged_ms).sum();
    assert_eq!(
        total, 105_000,
        "SUM over the groups must equal the raw total"
    );

    let ep1 = rolled
        .iter()
        .find(|s| s.source.as_deref() == Some("watch:ep1"))
        .unwrap();
    assert_eq!(
        ep1.engaged_ms, 90_000,
        "the two same-source sessions merged"
    );
    assert_eq!(ep1.started_at_ms, T0, "floored to the bucket start");
    assert_eq!(
        ep1.speaking_ms,
        Some(50_000),
        "speech sums across the group"
    );
    assert_eq!(ep1.spoken_token_count, Some(150));

    let ep2 = rolled
        .iter()
        .find(|s| s.source.as_deref() == Some("watch:ep2"))
        .unwrap();
    assert_eq!(
        ep2.speaking_ms, None,
        "a group with no speech stays None, never 0"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

/// The prefix clause behind `sessions_rolled_up_by_source_prefix` against
/// real Postgres: only the matching groups come back (the stats read's
/// padded import window must not re-transfer the whole rollup), the match is
/// case-sensitive like the Rust reference, a source-less row never matches,
/// and `None` keeps `sessions_rolled_up` exactly as it was.
#[tokio::test]
async fn rollup_source_prefix_filters_in_sql_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping rollup-prefix Postgres test");
        return;
    };
    let user = format!("it-rollup-prefix-{}", uuid::Uuid::new_v4());
    const T0: i64 = 1_753_189_200_000;
    const BUCKET_MS: i64 = 900_000;

    let session = |source: Option<&str>, at: i64, engaged: i64| {
        let mut s = savi_core::engagement::EngagementSession::new(
            savi_core::engagement::ActivityKind::Watch,
            "ja",
            engaged,
            source.map(str::to_string),
        );
        s.started_at_ms = at;
        s.ended_at_ms = at + engaged;
        s
    };

    store
        .ingest(
            &user,
            EventBatch {
                sessions: vec![
                    // Two imports of the same day in one bucket → one group.
                    session(
                        Some("import:netflix:70523:S1E1:2026-09-01:a"),
                        T0,
                        300_000,
                    ),
                    session(
                        Some("import:netflix:70523:S1E2:2026-09-01:b"),
                        T0 + 60_000,
                        120_000,
                    ),
                    // Measured rows the prefix read must NOT transfer.
                    session(Some("watch:ep1"), T0 + 120_000, 60_000),
                    session(
                        Some("ambient:com.spotify.client"),
                        T0 + 180_000,
                        30_000,
                    ),
                    // Case matters, and a missing source never matches.
                    session(
                        Some("IMPORT:NETFLIX:70523:S1E3:2026-09-01:c"),
                        T0 + 240_000,
                        10_000,
                    ),
                    session(None, T0 + 300_000, 5_000),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let imports = store
        .sessions_rolled_up_by_source_prefix(
            &user,
            Some("ja"),
            T0,
            T0 + BUCKET_MS,
            BUCKET_MS,
            "import:netflix:",
        )
        .await
        .unwrap();
    assert_eq!(
        imports.len(),
        2,
        "one group per import source, nothing else: {imports:?}"
    );
    assert!(imports.iter().all(|s| s
        .source
        .as_deref()
        .unwrap()
        .starts_with("import:netflix:")));
    let total: i64 = imports.iter().map(|s| s.engaged_ms).sum();
    assert_eq!(
        total, 420_000,
        "SUM over the import groups equals the raw import total"
    );

    let all = store
        .sessions_rolled_up(&user, Some("ja"), T0, T0 + BUCKET_MS, BUCKET_MS)
        .await
        .unwrap();
    assert_eq!(
        all.len(),
        6,
        "the unfiltered rollup is untouched by the new clause: {all:?}"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

/// The SQL behind `deliberate_ambient_sessions` mirrors `is_deliberate_bundle`
/// clause for clause (SV-49) — prefix match, case-insensitive bundle, the
/// `maccatalyst.` unwrap — against real Postgres, so the two rules cannot
/// drift apart unnoticed.
#[tokio::test]
async fn deliberate_ambient_filter_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping deliberate-ambient Postgres test"
        );
        return;
    };
    let user = format!("it-delib-{}", uuid::Uuid::new_v4());
    const T0: i64 = 1_753_189_200_000;

    let session = |id: &str,
                   kind: savi_core::engagement::ActivityKind,
                   source: &str,
                   at: i64| {
        let mut s = savi_core::engagement::EngagementSession::new(
            kind,
            "es",
            60_000,
            Some(source.to_string()),
        );
        s.id = format!("{user}-{id}");
        s.started_at_ms = at;
        s.ended_at_ms = at + 60_000;
        s
    };
    use savi_core::engagement::ActivityKind::{Ambient, Watch};
    store
        .ingest(
            &user,
            EventBatch {
                sessions: vec![
                    session(
                        "hit",
                        Ambient,
                        "ambient:com.rosettastone.Learn",
                        T0,
                    ),
                    session(
                        "wrapped",
                        Ambient,
                        concat!(
                            "ambient:maccatalyst.com.",
                            "rosettastone.totale.companionhd"
                        ),
                        T0 + 60_000,
                    ),
                    session(
                        "cased",
                        Ambient,
                        "ambient:com.Rosettastone.Other",
                        T0 + 120_000,
                    ),
                    session(
                        "noise",
                        Ambient,
                        "ambient:com.spotify.client",
                        T0 + 180_000,
                    ),
                    session("watch", Watch, "watch:ep1", T0 + 240_000),
                    // In the log but outside the asked window.
                    session(
                        "late",
                        Ambient,
                        "ambient:com.rosettastone.Learn",
                        T0 + 7_200_000,
                    ),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let bundles = vec!["com.rosettastone".to_string()];
    let got = store
        .deliberate_ambient_sessions(
            &user,
            Some("es"),
            T0 - 1,
            T0 + 3_600_000,
            &bundles,
        )
        .await
        .unwrap();
    let mut ids: Vec<String> = got.iter().map(|s| s.id.clone()).collect();
    ids.sort_unstable();
    let expect: Vec<String> = ["cased", "hit", "wrapped"]
        .iter()
        .map(|id| format!("{user}-{id}"))
        .collect();
    assert_eq!(
        ids, expect,
        "exactly the named app's ambient rows, window-scoped"
    );

    assert!(
        store
            .deliberate_ambient_sessions(
                &user,
                Some("es"),
                T0 - 1,
                T0 + 3_600_000,
                &[]
            )
            .await
            .unwrap()
            .is_empty(),
        "no named apps, no rows"
    );

    store.purge_user_events_and_projection(&user).await.unwrap();
}

// ── SV-10's two tables, which no Postgres test touched before ──────────────

fn chat_row(id: &str, lang: &str, key: &str, parts: i32) -> ChatSessionRow {
    ChatSessionRow {
        id: id.into(),
        lang: lang.into(),
        title: "Check-in".into(),
        goal: "Check the bag.".into(),
        target_lemmas: "maleta".into(),
        covered_lemmas: String::new(),
        turn_count: 0,
        outcome: None,
        object_key: key.into(),
        part_count: parts,
        started_at_ms: 1,
        ended_at_ms: None,
        updated_at_ms: 1,
        deleted_at_ms: None,
    }
}

fn turn(parts: i32) -> ChatTurnUpdate {
    ChatTurnUpdate {
        covered_lemmas: "maleta".into(),
        turn_count: parts,
        outcome: None,
        part_count: parts,
        ended_at_ms: None,
        updated_at_ms: 2,
    }
}

#[tokio::test]
async fn chat_sessions_upsert_append_and_delete_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());

    store
        .chat_session_put(&user, chat_row("s1", "es", "chat/old.json", 0))
        .await
        .unwrap();
    let after = store
        .chat_session_append(&user, "s1", turn(3))
        .await
        .unwrap();
    let ChatWrite::Done(after) = after else {
        panic!("an existing scene takes the turn: {after:?}");
    };
    assert_eq!(after.part_count, 3);
    assert_eq!(after.covered_lemmas, "maleta");

    // Re-saving the head (a re-plan) keeps the parts, the language and the
    // start, and moves the head pointer — the in-memory store's behaviour.
    store
        .chat_session_put(&user, chat_row("s1", "fr", "chat/new.json", 0))
        .await
        .unwrap();
    let row = store.chat_session(&user, "s1").await.unwrap().unwrap();
    assert_eq!(row.part_count, 3, "part_count never goes down");
    assert_eq!(row.lang, "es");
    assert_eq!(row.object_key, "chat/new.json");

    // Deleting leaves a tombstone with its text wiped, and it drops out of
    // the list.
    let tomb = store
        .chat_session_tombstone(&user, "s1", 50)
        .await
        .unwrap()
        .expect("the scene exists");
    assert_eq!(tomb.deleted_at_ms, Some(50));
    assert_eq!((tomb.title.as_str(), tomb.goal.as_str()), ("", ""));
    assert_eq!(tomb.target_lemmas, "");
    assert!(store.chat_sessions(&user, None).await.unwrap().is_empty());
    // A repeated delete keeps the first stamp.
    let again = store
        .chat_session_tombstone(&user, "s1", 99)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(again.deleted_at_ms, Some(50));

    // An append never resurrects it, but its part is COUNTED, so a retried
    // delete still knows to remove the object.
    assert_eq!(
        store
            .chat_session_append(&user, "s1", turn(4))
            .await
            .unwrap(),
        ChatWrite::Deleted
    );
    let row = store.chat_session(&user, "s1").await.unwrap().unwrap();
    assert_eq!(row.part_count, 4);
    assert_eq!(row.title, "", "the refused append wrote no text");
    // Nor does a head write.
    assert_eq!(
        store
            .chat_session_put(&user, chat_row("s1", "es", "k", 0))
            .await
            .unwrap(),
        ChatWrite::Deleted
    );
    let row = store.chat_session(&user, "s1").await.unwrap().unwrap();
    assert_eq!(row.deleted_at_ms, Some(50));
    assert_eq!(row.title, "");

    // And it is scoped: another user's id never matches.
    store
        .chat_session_put(&user, chat_row("s2", "es", "k", 0))
        .await
        .unwrap();
    assert_eq!(
        store
            .chat_session_append("someone-else", "s2", turn(1))
            .await
            .unwrap(),
        ChatWrite::Missing
    );
    assert!(store
        .chat_session_tombstone("someone-else", "s2", 1)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn api_keys_round_trip_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let row = ApiKeyRow {
        id: "k1".into(),
        provider: "anthropic".into(),
        key_value: "c2VhbGVk".into(),
        label: Some("mine".into()),
        exhausted_until_ms: 0,
        created_at_ms: 5,
        model: None,
        sealed: true,
    };
    assert!(store
        .api_key_put(&user, row.clone(), KeyCaps::NONE)
        .await
        .unwrap());
    let rows = store.api_keys(&user, Some("anthropic")).await.unwrap();
    assert_eq!(rows, vec![row]);
    assert!(store
        .api_keys("someone-else", None)
        .await
        .unwrap()
        .is_empty());
    assert!(!store.api_key_delete("someone-else", "k1").await.unwrap());
    assert!(store.api_key_delete(&user, "k1").await.unwrap());
    assert!(store.api_keys(&user, None).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_key_inserts_cannot_exceed_the_caps_on_real_postgres() {
    // The count and the insert were two statements, so sixteen simultaneous
    // POSTs all counted zero and all inserted. The caps must hold for both
    // the per-provider limit and the total.
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    // Eight stores, eight connections: the test store holds ONE connection,
    // which would serialize every insert and prove nothing. Separate stores
    // are also the case that matters, several cloud instances at once, which
    // an in-process lock could never cover.
    let url = std::env::var("DATABASE_URL").unwrap();
    let mut instances = vec![std::sync::Arc::new(store)];
    for _ in 1..8 {
        instances.push(std::sync::Arc::new(
            PgStore::connect_for_tests(&url).await.unwrap(),
        ));
    }
    let store = instances[0].clone();
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let caps = KeyCaps {
        per_provider: 3,
        total: 5,
    };
    let row = |i: usize, provider: &str| ApiKeyRow {
        // Ids are the table's primary key on their own, so unique per run.
        id: format!("{user}-{provider}{i}"),
        provider: provider.into(),
        key_value: "c2VhbGVk".into(),
        label: None,
        exhausted_until_ms: 0,
        created_at_ms: i as i64,
        model: None,
        sealed: true,
    };
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(32));
    let mut tasks = Vec::new();
    for i in 0..16 {
        for (p, provider) in ["anthropic", "openai"].into_iter().enumerate() {
            let store = instances[(i * 2 + p) % instances.len()].clone();
            let (user, row) = (user.clone(), row(i, provider));
            let barrier = barrier.clone();
            tasks.push(tokio::spawn(async move {
                barrier.wait().await;
                store.api_key_put(&user, row, caps).await.unwrap()
            }));
        }
    }
    let mut accepted = 0;
    for t in tasks {
        accepted += usize::from(t.await.unwrap());
    }
    let held = store.api_keys(&user, None).await.unwrap();
    assert_eq!(accepted, held.len());
    assert_eq!(held.len(), 5, "the total cap");
    for provider in ["anthropic", "openai"] {
        let n = held.iter().filter(|r| r.provider == provider).count();
        assert!(n <= 3, "{provider}: {n} keys over the per-provider cap");
    }
    for r in held {
        store.api_key_delete(&user, &r.id).await.unwrap();
    }
}

#[tokio::test]
async fn sv10_tables_have_row_level_security_on() {
    // With RLS on and no policy, Supabase's Data API roles see nothing. The
    // cloud is unaffected: it connects as the owner.
    let Some(_store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    let url = std::env::var("DATABASE_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    for table in [
        "chat_sessions",
        "api_keys",
        "lemma_scene_lapse",
        "episode_recall",
    ] {
        let on: bool = sqlx::query_scalar(
            "SELECT relrowsecurity FROM pg_class WHERE relname = $1",
        )
        .bind(table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(on, "{table} must have row-level security enabled");
    }
}

#[tokio::test]
async fn recall_and_word_history_are_private_on_postgres() {
    let Some(store) = connect().await else {
        return;
    };
    let user = format!("recall-history-{}", uuid::Uuid::new_v4());
    let other = format!("{user}-other");
    let key = "a".repeat(64);
    for (slot, value) in [(0, "baseline"), (1, "first"), (1, "retry")] {
        store.recall(&user, &key, slot, Some(value)).await.unwrap();
    }
    assert_eq!(
        store.recall(&user, &key, 0, None).await.unwrap(),
        ["baseline", "first"]
    );
    assert!(store
        .recall(&other, &key, 0, None)
        .await
        .unwrap()
        .is_empty());

    let mut exact = TokenEncounter::new("ja", "食べる", None);
    exact.occurred_at_ms = 10;
    let mut related = TokenEncounter::new("ja", "食べた", None);
    related.occurred_at_ms = 20;
    store
        .ingest(
            &user,
            EventBatch {
                encounters: vec![exact, related],
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let (rows, ratings) =
        store.word_history(&user, "ja", "食べる").await.unwrap();
    let surfaces: Vec<_> =
        rows.iter().map(|row| row.surface.as_str()).collect();
    assert_eq!(surfaces, ["食べた", "食べる"]);
    assert!(ratings.is_empty());
    let (rows, ratings) =
        store.word_history(&other, "ja", "食べる").await.unwrap();
    assert!(rows.is_empty() && ratings.is_empty());
}
