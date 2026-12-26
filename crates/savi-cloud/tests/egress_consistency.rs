#![cfg(feature = "postgres")]
use savi_cloud::store::{PersistedProjection, PgStore, SnapshotSave, Store};
use savi_core::{encounter::TokenEncounter, sync::EventBatch};
fn snapshot(count: i64, seq: i64) -> PersistedProjection {
    PersistedProjection {
        rows: vec![savi_cloud::lemma_state::LemmaRow {
            lemma: format!("snapshot-{count}"),
            cards: Default::default(),
            surface_upper: 0,
            surface_total: 1,
            encountered_as: vec![],
            review_days: vec![],
            agg: Default::default(),
            maturity: None,
            scene_lapses: Vec::new(),
        }],
        folded_rows: count,
        folded_through_seq: seq,
        max_occurred_at_ms: count,
    }
}
async fn store() -> PgStore {
    let url = std::env::var("SAVI_EGRESS_TEST_DATABASE_URL")
        .expect("isolated database required");
    assert!(
        url.starts_with("postgres://savi_egress@127.0.0.1:55441/"),
        "never run against production"
    );
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    store
}
#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn snapshot_restores_every_component_nulls_and_form_order() {
    use savi_core::review::{Direction, EncounterRef, LemmaCards, PairState};
    let store = store().await;
    let user = uuid::Uuid::new_v4().to_string();
    let v = savi_cloud::lemma_state::PROJECTION_VERSION;
    let mut p = snapshot(20, 100);
    let row = &mut p.rows[0];
    row.surface_upper = 3;
    row.surface_total = 5;
    row.agg.exposures = 7;
    row.agg.first_seen_ms = Some(11);
    row.agg.last_seen_ms = 99;
    row.agg.latest_known_at = Some(77);
    row.agg.latest_box_at = Some(33);
    row.agg.bucket_since_ms = Some(55);
    row.agg.exposure_days.extend([1, 3, 9]);
    row.review_days = vec![2, 4];
    row.maturity = Some((false, 88));
    row.scene_lapses = vec!["scene-a".into(), "scene-b".into()];
    row.encountered_as = vec![
        EncounterRef {
            surface: "猫".into(),
            source: Some("line:later".into()),
            at_ms: 99,
        },
        EncounterRef {
            surface: "猫".into(),
            source: None,
            at_ms: 10,
        },
    ];
    for direction in [Direction::Comprehension, Direction::Production] {
        let mut cards = LemmaCards::default();
        for (key, label) in [("one", Some("cat")), ("two", None)] {
            cards.senses.insert(
                key.into(),
                PairState {
                    stability: 1.25,
                    difficulty: 2.5,
                    anchor_ms: 77,
                    reviews: 3,
                },
            );
            cards.exposure.insert(key.into(), 4);
            if let Some(label) = label {
                cards.labels.insert(key.into(), label.into());
            }
        }
        row.cards.insert(direction, cards);
    }
    let mut empty = snapshot(0, 0).rows.remove(0);
    empty.lemma = "null-fields".into();
    p.rows.insert(0, empty);
    store.lemma_state_save(&user, "ja", &p, v).await.unwrap();
    let other_user = uuid::Uuid::new_v4().to_string();
    let mut other = snapshot(40, 400);
    other.rows[0].lemma = p.rows[1].lemma.clone();
    other.max_occurred_at_ms = 4000;
    store
        .lemma_state_save(&other_user, "ja", &other, v)
        .await
        .unwrap();
    for (owner, expected) in [(&user, &p), (&other_user, &other)] {
        let actual = store
            .lemma_state_load(owner, "ja", v)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                actual.folded_rows,
                actual.folded_through_seq,
                actual.max_occurred_at_ms,
            ),
            (
                expected.folded_rows,
                expected.folded_through_seq,
                expected.max_occurred_at_ms,
            )
        );
        assert_eq!(
            serde_json::to_value(&actual.rows).unwrap(),
            serde_json::to_value(&expected.rows).unwrap()
        );
    }
    assert!(store
        .lemma_state_load(&user, "ja", v + 1)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .lemma_state_load(&user, "es", v)
        .await
        .unwrap()
        .is_none());
}
#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn stale_snapshot_cannot_replace_newer_and_late_commits_can_advance_count(
) {
    let store = store().await;
    let user = uuid::Uuid::new_v4().to_string();
    let v = savi_cloud::lemma_state::PROJECTION_VERSION;
    store
        .lemma_state_save(&user, "ja", &snapshot(20, 100), v)
        .await
        .unwrap();
    assert_eq!(
        store
            .lemma_state_save(&user, "ja", &snapshot(10, 90), v)
            .await
            .unwrap(),
        SnapshotSave::Superseded
    );
    let saved = store
        .lemma_state_load(&user, "ja", v)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.folded_rows, 20);
    store
        .lemma_state_save(&user, "ja", &snapshot(21, 100), v)
        .await
        .unwrap();
    assert_eq!(
        store
            .lemma_state_load(&user, "ja", v)
            .await
            .unwrap()
            .unwrap()
            .folded_rows,
        21
    );
    assert_eq!(
        store
            .lemma_state_save(&user, "ja", &snapshot(20, 101), v)
            .await
            .unwrap(),
        SnapshotSave::Superseded
    );
    assert_eq!(
        store
            .lemma_state_load(&user, "ja", v)
            .await
            .unwrap()
            .unwrap()
            .folded_rows,
        21
    );
    assert_eq!(
        store
            .lemma_state_save(&user, "ja", &snapshot(1, 1), v + 1)
            .await
            .unwrap(),
        SnapshotSave::Saved
    );
    assert_eq!(
        store
            .lemma_state_save(&user, "ja", &snapshot(30, 200), v)
            .await
            .unwrap(),
        SnapshotSave::Superseded
    );
    assert_eq!(
        store
            .lemma_state_load(&user, "ja", v + 1)
            .await
            .unwrap()
            .unwrap()
            .folded_rows,
        1
    );
}
#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn concurrent_publishers_and_readers_never_mix_snapshot_parts() {
    let writer = store().await;
    let writer2 = store().await;
    let reader = store().await;
    let user = uuid::Uuid::new_v4().to_string();
    let v = savi_cloud::lemma_state::PROJECTION_VERSION;
    writer
        .lemma_state_save(&user, "ja", &snapshot(1, 1), v)
        .await
        .unwrap();
    let a = async {
        for n in 2..35 {
            writer
                .lemma_state_save(&user, "ja", &snapshot(n, n), v)
                .await
                .unwrap();
        }
    };
    let b = async {
        for n in 35..70 {
            writer2
                .lemma_state_save(&user, "ja", &snapshot(n, n), v)
                .await
                .unwrap();
        }
    };
    let c = async {
        for _ in 0..120 {
            let p = reader
                .lemma_state_load(&user, "ja", v)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(p.rows.len(), 1);
            assert_eq!(p.rows[0].lemma, format!("snapshot-{}", p.folded_rows));
        }
    };
    tokio::join!(a, b, c);
    assert_eq!(
        reader
            .lemma_state_load(&user, "ja", v)
            .await
            .unwrap()
            .unwrap()
            .folded_rows,
        69
    );
}
#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn concurrent_ingestion_reads_events_and_count_from_one_snapshot() {
    let writer = store().await;
    let reader = store().await;
    let user = uuid::Uuid::new_v4().to_string();
    let write = async {
        for _ in 0..120 {
            writer
                .ingest(
                    &user,
                    EventBatch {
                        encounters: vec![TokenEncounter::new(
                            "ja",
                            "食べる",
                            None,
                        )],
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
        }
    };
    let read = async {
        for _ in 0..120 {
            let d = reader.streams_since(&user, "ja", i64::MIN).await.unwrap();
            assert_eq!(d.streams.0.len() as i64, d.total_rows);
        }
    };
    tokio::join!(write, read);
}

#[tokio::test]
#[ignore = "explicit isolated PostgreSQL benchmark"]
async fn bounded_pool_workload() {
    let url = std::env::var("SAVI_EGRESS_TEST_DATABASE_URL").unwrap();
    assert!(url.starts_with("postgres://savi_egress@127.0.0.1:55441/"));
    let store = std::sync::Arc::new(PgStore::connect(&url).await.unwrap());
    store.migrate().await.unwrap();
    let user = uuid::Uuid::new_v4().to_string();
    store
        .ingest(
            &user,
            EventBatch {
                encounters: (0..10_000)
                    .map(|_| TokenEncounter::new("ja", "食べる", None))
                    .collect(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let start = std::time::Instant::now();
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..8 {
        let store = store.clone();
        let user = user.clone();
        tasks.spawn(async move {
            let mut times = vec![];
            for _ in 0..5 {
                let t = std::time::Instant::now();
                let d =
                    store.streams_since(&user, "ja", i64::MIN).await.unwrap();
                assert_eq!(d.total_rows, 10_000);
                assert_eq!(d.streams.0.len(), 10_000);
                times.push(t.elapsed().as_millis());
            }
            times
        });
    }
    let mut times = vec![];
    while let Some(t) = tasks.join_next().await {
        times.extend(t.unwrap());
    }
    times.sort();
    println!(
        "BENCH pool={} requests={} rows=400000 elapsed_ms={} p95_ms={}",
        std::env::var("SAVI_DB_MAX_CONNECTIONS").unwrap_or_else(|_| "2".into()),
        times.len(),
        start.elapsed().as_millis(),
        times[times.len() * 95 / 100]
    );
}
