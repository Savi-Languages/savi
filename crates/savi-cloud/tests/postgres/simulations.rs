use super::fixtures::connect;
use super::*;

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
