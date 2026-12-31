use super::fixtures::connect;
use super::*;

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
    assert_eq!(
        store
            .pending_history_forms(&user, "ja")
            .await
            .unwrap()
            .len(),
        2
    );
    store
        .index_history_forms(
            &user,
            "ja",
            vec![
                ("食べた".into(), Some("食べる".into())),
                ("食べる".into(), Some("食べる".into())),
            ],
        )
        .await
        .unwrap();
    assert!(store
        .pending_history_forms(&user, "ja")
        .await
        .unwrap()
        .is_empty());
    let (rows, ratings) =
        store.word_history(&user, "ja", "食べる").await.unwrap();
    let surfaces: Vec<_> =
        rows.iter().map(|row| row.surface.as_str()).collect();
    assert_eq!(surfaces, ["食べた", "食べる"]);
    assert!(ratings.is_empty());
    let (rows, ratings) =
        store.word_history(&other, "ja", "食べる").await.unwrap();
    assert!(rows.is_empty() && ratings.is_empty());
    for at in [20, 10] {
        assert_eq!(
            store
                .history_cutoff(&user, "ja", "食べる", Some(at))
                .await
                .unwrap(),
            Some(20)
        );
    }
    assert_eq!(
        store
            .history_cutoff(&other, "ja", "食べる", None)
            .await
            .unwrap(),
        None
    );
    assert!(store
        .word_history(&user, "ja", "食べる")
        .await
        .unwrap()
        .0
        .is_empty());
    assert_eq!(store.streams(&user, "ja").await.unwrap().0.len(), 2);
}
