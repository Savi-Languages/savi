use super::*;

fn sim_row(
    id: &str,
    lang: &str,
    tmdb_id: i64,
    season: i32,
    created_at_ms: i64,
) -> ShowSimulationRow {
    ShowSimulationRow {
        id: id.into(),
        lang: lang.into(),
        tmdb_id,
        media_type: "tv".into(),
        season_number: Some(season),
        title: "Dark".into(),
        poster_url: None,
        rating: Some(8.4),
        episode_count: 10,
        total_runtime_minutes: 510.0,
        known_ratio: 0.83,
        gain_per_hour: 6.2,
        gained_count: 53,
        seeded_count: 210,
        words_per_minute: 131.0,
        speaking_ms: 14_810_000,
        token_count: 42_310,
        reviews_per_day: 20.0,
        view_minutes_per_day: 60.0,
        watch_glossed: true,
        sim_days: 9,
        created_at_ms,
    }
}

/// A film simulation (SV-48): no season, `media_type` "movie". Two calls
/// share `tmdb_id` 550 so they collide on the same identity — the point
/// of `simulation_put_replaces_the_same_movie` below.
fn movie_row(id: &str) -> ShowSimulationRow {
    ShowSimulationRow {
        media_type: "movie".into(),
        season_number: None,
        ..sim_row(id, "es", 550, 1, 1000)
    }
}

/// A series simulation sharing `tmdb_id` 550 with `movie_row` — exercises
/// that `media_type` alone (not `tmdb_id`) tells a film and a series apart.
fn tv_row(id: &str, season: i32) -> ShowSimulationRow {
    sim_row(id, "es", 550, season, 1000)
}

fn gain(lemma: &str) -> SimGainRow {
    SimGainRow {
        lemma: lemma.into(),
        end_stability_days: 25.0,
        band: Some(1),
        supersense: Some("noun.food".into()),
    }
}

/// Glossed vs unglossed are DIFFERENT simulations of the same season, not
/// a re-run of one: the two rates describe the user's schedule (fixed
/// circumstances), while glossing is a free choice that changes how the
/// learning happens — so both must sit on the watchlist to be compared.
#[tokio::test]
async fn glossing_variants_of_one_season_coexist() {
    let store = InMemoryStore::default();
    let glossed = ShowSimulationRow {
        watch_glossed: true,
        ..sim_row("glossed", "es", 70523, 1, 1000)
    };
    let unglossed = ShowSimulationRow {
        watch_glossed: false,
        ..sim_row("unglossed", "es", 70523, 1, 2000)
    };
    store
        .simulation_put("u1", glossed.clone(), &[], &[gain("decir")])
        .await
        .unwrap();
    store
        .simulation_put("u1", unglossed.clone(), &[], &[gain("casa")])
        .await
        .unwrap();

    let sims = store.simulations("u1", "es").await.unwrap();
    assert_eq!(sims.len(), 2, "both glossing variants stay: {sims:?}");
    assert!(store
        .simulation_get("u1", "glossed")
        .await
        .unwrap()
        .is_some());
    assert!(store
        .simulation_get("u1", "unglossed")
        .await
        .unwrap()
        .is_some());

    // Re-running ONE variant replaces only its own row.
    let reglossed = ShowSimulationRow {
        watch_glossed: true,
        ..sim_row("glossed2", "es", 70523, 1, 3000)
    };
    store
        .simulation_put("u1", reglossed, &[], &[])
        .await
        .unwrap();
    let sims = store.simulations("u1", "es").await.unwrap();
    assert_eq!(sims.len(), 2, "still two: {sims:?}");
    assert!(
        store
            .simulation_get("u1", "glossed")
            .await
            .unwrap()
            .is_none(),
        "old glossed gone"
    );
    assert!(
        store
            .simulation_get("u1", "unglossed")
            .await
            .unwrap()
            .is_some(),
        "the unglossed variant is untouched by a glossed re-run"
    );
}

#[tokio::test]
async fn simulation_put_replaces_the_same_show_season() {
    let store = InMemoryStore::default();
    store
        .simulation_put(
            "u1",
            sim_row("s1", "es", 70523, 1, 1000),
            &["Drama".into()],
            &[gain("decir")],
        )
        .await
        .unwrap();
    store
        .simulation_put(
            "u1",
            sim_row("s2", "es", 70523, 1, 2000),
            &["Crime".into()],
            &[],
        )
        .await
        .unwrap();

    let sims = store.simulations("u1", "es").await.unwrap();
    assert_eq!(sims.len(), 1, "re-run replaces, never accumulates");
    assert_eq!(sims[0].0.id, "s2");
    assert_eq!(sims[0].1, vec!["Crime".to_string()]);
    assert!(
        store.simulation_get("u1", "s1").await.unwrap().is_none(),
        "the replaced row (and its children) is gone"
    );

    // A different season of the same show is its own row.
    store
        .simulation_put("u1", sim_row("s3", "es", 70523, 2, 3000), &[], &[])
        .await
        .unwrap();
    assert_eq!(store.simulations("u1", "es").await.unwrap().len(), 2);
}

/// SV-48: a film has no season, so two runs of the same movie must still
/// replace on rerun — the `season_number.unwrap_or(-1)` identity, not a
/// real season number, is what makes the two collide.
#[tokio::test]
async fn simulation_put_replaces_the_same_movie() {
    let store = InMemoryStore::default();
    let first = movie_row("a");
    // same user/lang/tmdb/media_type, no season
    let second = movie_row("b");
    store.simulation_put("u", first, &[], &[]).await.unwrap();
    store.simulation_put("u", second, &[], &[]).await.unwrap();
    let rows = store.simulations("u", "es").await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0.id, "b");
    assert_eq!(rows[0].0.season_number, None);
}

/// `media_type` is part of the identity (SV-48): a film and a series can
/// share a `tmdb_id` without colliding.
#[tokio::test]
async fn a_film_and_a_series_with_one_tmdb_id_are_two_rows() {
    let store = InMemoryStore::default();
    store
        .simulation_put("u", movie_row("m"), &[], &[])
        .await
        .unwrap();
    store
        .simulation_put("u", tv_row("t", 1), &[], &[])
        .await
        .unwrap();
    assert_eq!(store.simulations("u", "es").await.unwrap().len(), 2);
}

#[tokio::test]
async fn simulations_list_is_newest_first_and_lang_scoped() {
    let store = InMemoryStore::default();
    store
        .simulation_put("u1", sim_row("old", "es", 1, 1, 1000), &[], &[])
        .await
        .unwrap();
    store
        .simulation_put("u1", sim_row("new", "es", 2, 1, 2000), &[], &[])
        .await
        .unwrap();
    store
        .simulation_put("u1", sim_row("ja", "ja", 3, 1, 3000), &[], &[])
        .await
        .unwrap();

    let es = store.simulations("u1", "es").await.unwrap();
    assert_eq!(
        es.iter().map(|(r, _)| r.id.as_str()).collect::<Vec<_>>(),
        vec!["new", "old"]
    );
}

#[tokio::test]
async fn simulation_get_delete_cascade_and_user_isolation() {
    let store = InMemoryStore::default();
    store
        .simulation_put(
            "u1",
            sim_row("s1", "es", 70523, 1, 1000),
            &["Drama".into()],
            &[gain("decir"), gain("casa")],
        )
        .await
        .unwrap();

    let (_, genres, gains) = store
        .simulation_get("u1", "s1")
        .await
        .unwrap()
        .expect("owner sees it");
    assert_eq!(genres, vec!["Drama".to_string()]);
    assert_eq!(gains.len(), 2);
    assert_eq!(gains[0].lemma, "casa", "gains come back lemma-sorted");

    assert!(
        store.simulation_get("u2", "s1").await.unwrap().is_none(),
        "foreign row reads as absent"
    );
    assert!(
        !store.simulation_delete("u2", "s1").await.unwrap(),
        "foreign delete is a no-op"
    );
    assert!(store.simulation_delete("u1", "s1").await.unwrap());
    assert!(store.simulation_get("u1", "s1").await.unwrap().is_none());
    assert!(store.simulations("u1", "es").await.unwrap().is_empty());
}

#[tokio::test]
async fn subtitle_upload_replaces_on_identity_and_isolates_users() {
    let store = InMemoryStore::default();
    let mk = |content: &str, at: i64| SubtitleUploadRow {
        lang: "es".into(),
        tmdb_id: 70523,
        season_number: 1,
        episode_number: 3,
        file_name: Some("ep3.srt".into()),
        content: content.into(),
        created_at_ms: at,
    };
    store
        .subtitle_upload_put("u1", mk("v1", 1000))
        .await
        .unwrap();
    store
        .subtitle_upload_put("u1", mk("v2", 2000))
        .await
        .unwrap();

    let hit = store
        .subtitle_upload_get("u1", "es", 70523, 1, 3)
        .await
        .unwrap()
        .expect("identity hit");
    assert_eq!(hit.content, "v2", "re-upload replaces, never duplicates");

    // Every identity column scopes the lookup; other users see nothing.
    assert!(store
        .subtitle_upload_get("u1", "es", 70523, 1, 4)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .subtitle_upload_get("u1", "es", 70523, 2, 3)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .subtitle_upload_get("u1", "ja", 70523, 1, 3)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .subtitle_upload_get("u2", "es", 70523, 1, 3)
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn api_key_mark_exhausted_updates_the_row() {
    let store = InMemoryStore::default();
    let row = ApiKeyRow {
        id: "k1".into(),
        provider: "opensubtitles".into(),
        key_value: "abc".into(),
        label: None,
        exhausted_until_ms: 0,
        created_at_ms: 1000,
        sealed: false,
        model: None,
    };
    store.api_key_put("u1", row, KeyCaps::NONE).await.unwrap();
    store
        .api_key_mark_exhausted("u1", "k1", 99_000)
        .await
        .unwrap();
    let keys = store.api_keys("u1", Some("opensubtitles")).await.unwrap();
    assert_eq!(keys[0].exhausted_until_ms, 99_000);
    // Another user cannot poison the row.
    store.api_key_mark_exhausted("u2", "k1", 5).await.unwrap();
    assert_eq!(
        store.api_keys("u1", None).await.unwrap()[0].exhausted_until_ms,
        99_000
    );
}
