use super::*;

#[tokio::test]
async fn postgres_bootstraps_the_migration_ledger_under_lock() {
    use sqlx::Connection;
    use std::time::Duration;

    let Ok(url) = std::env::var("SAVI_TEST_DATABASE_URL") else {
        return;
    };
    let mut isolated = url::Url::parse(&url).unwrap();
    assert_eq!(isolated.host_str(), Some("127.0.0.1"));
    assert_eq!(isolated.path(), "/savi_feature_test");
    assert!(isolated.query().is_none());

    let schema = format!("migration_{}", uuid::Uuid::new_v4().simple());
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    sqlx::raw_sql(&format!("CREATE SCHEMA {schema}"))
        .execute(&mut db)
        .await
        .unwrap();
    isolated
        .query_pairs_mut()
        .append_pair("options[search_path]", &schema);

    let mut observer =
        sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    let mut blocker = db.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(0x5A56_4D49_4752_0001_i64)
        .execute(&mut *blocker)
        .await
        .unwrap();

    let first = PgStore::connect_for_tests(isolated.as_str()).await.unwrap();
    let second = PgStore::connect_for_tests(isolated.as_str()).await.unwrap();
    let mut pids = Vec::new();
    for store in [&first, &second] {
        let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&store.pool)
            .await
            .unwrap();
        pids.push(pid);
    }
    let migrate = |store: PgStore| async move { store.migrate().await };
    let one = tokio::spawn(migrate(first));
    let two = tokio::spawn(migrate(second));
    let waited = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let waiters: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity
                 WHERE pid=ANY($1) AND state='idle'
                 AND backend_xmin IS NULL
                 AND query LIKE 'SELECT pg_try_advisory_lock%'",
            )
            .persistent(false)
            .bind(&pids)
            .fetch_one(&mut observer)
            .await
            .unwrap();
            if waiters == 2 || one.is_finished() || two.is_finished() {
                return waiters == 2;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap_or(false);
    let ledger = format!("{schema}.schema_migrations");
    let early: Option<String> =
        sqlx::query_scalar("SELECT to_regclass($1)::text")
            .bind(&ledger)
            .fetch_one(&mut *blocker)
            .await
            .unwrap();
    blocker.rollback().await.unwrap();

    tokio::time::timeout(Duration::from_secs(60), async {
        one.await.unwrap().unwrap();
        two.await.unwrap().unwrap();
    })
    .await
    .expect("concurrent migrations did not finish");
    let count_sql = format!("SELECT count(*) FROM {ledger}");
    let applied: i64 = sqlx::query_scalar(&count_sql)
        .fetch_one(&mut db)
        .await
        .unwrap();
    sqlx::raw_sql(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&mut db)
        .await
        .unwrap();
    assert!(waited, "both migrations should wait for the same lock");
    assert!(
        early.is_none(),
        "the ledger appeared before taking the lock"
    );
    assert_eq!(applied, super::MIGRATIONS.len() as i64);
}

#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn snapshot_transactions_tolerate_existing_pooler_statement_names() {
    let url = std::env::var("SAVI_EGRESS_TEST_DATABASE_URL")
        .expect("isolated database required");
    assert!(url == "postgres://savi_egress@127.0.0.1:55441/postgres");
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    // Reproduce a pooled backend carrying statements from another client.
    // raw_sql uses the simple protocol and does not advance SQLx's IDs.
    let mut conn = store.pool.acquire().await.unwrap();
    sqlx::raw_sql("DEALLOCATE ALL")
        .execute(&mut *conn)
        .await
        .unwrap();
    let names = (1..=4096)
        .map(|id| format!("PREPARE sqlx_s_{id} AS SELECT 1;"))
        .collect::<String>();
    sqlx::raw_sql(&names).execute(&mut *conn).await.unwrap();
    drop(conn);
    let user = uuid::Uuid::new_v4().to_string();
    let version = crate::lemma_state::PROJECTION_VERSION;
    assert!(store
        .lemma_state_load(&user, "ja", version)
        .await
        .unwrap()
        .is_none());
    let snapshot = PersistedProjection {
        rows: vec![],
        folded_rows: 0,
        folded_through_seq: i64::MIN,
        max_occurred_at_ms: i64::MIN,
    };
    assert_eq!(
        store
            .lemma_state_save(&user, "ja", &snapshot, version)
            .await
            .unwrap(),
        SnapshotSave::Saved
    );
    assert!(store
        .lemma_state_load(&user, "ja", version)
        .await
        .unwrap()
        .is_some());
    assert_eq!(
        store
            .streams_since(&user, "ja", i64::MIN)
            .await
            .unwrap()
            .total_rows,
        0
    );
    assert!(store
        .watch_review_untimed_candidates(&user, "ja", "fixture")
        .await
        .unwrap()
        .is_empty());
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pg_prepared_statements")
            .persistent(false)
            .fetch_one(&store.pool)
            .await
            .unwrap();
    assert_eq!(
        count, 4096,
        "snapshot and Watch Review must preserve named statements"
    );
}

#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn reading_tolerates_existing_pooler_statement_names() {
    let url = std::env::var("SAVI_EGRESS_TEST_DATABASE_URL")
        .expect("isolated database required");
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.host_str(), Some("127.0.0.1"));
    assert_eq!(parsed.path(), "/postgres");
    assert!(parsed.query().is_none());
    assert!(matches!(
        (parsed.username(), parsed.password(), parsed.port()),
        ("savi_egress", None, Some(55441))
            | ("postgres", Some("test"), Some(_))
    ));
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    let mut conn = store.pool.acquire().await.unwrap();
    sqlx::raw_sql("DEALLOCATE ALL")
        .execute(&mut *conn)
        .await
        .unwrap();
    let names = (1..=4096)
        .map(|id| format!("PREPARE sqlx_s_{id} AS SELECT 1;"))
        .collect::<String>();
    sqlx::raw_sql(&names).execute(&mut *conn).await.unwrap();
    drop(conn);
    let user = uuid::Uuid::new_v4().to_string();
    let id = uuid::Uuid::new_v4().to_string();
    let record: crate::reading::Record =
        serde_json::from_value(serde_json::json!({
            "document": {"id": id,
                 "title":"Fixture",
                 "author":"Test",
                 "lang":"ja",
                "sentences":[{"text":"猫。","startMs":0,"endMs":1500}]},
            "progress":{}, "version":1, "updatedAtMs":1
        }))
        .unwrap();
    assert!(store.reading_list(&user).await.unwrap().is_empty());
    assert!(store.reading_get(&user, &id).await.unwrap().is_none());
    assert!(store.reading_create(&user, record.clone()).await.unwrap().1);
    assert!(!store.reading_create(&user, record).await.unwrap().1);
    let progress = crate::reading::Progress {
        audio_ms: 500,
        ..Default::default()
    };
    assert_eq!(
        store
            .reading_update(&user, &id, 1, progress)
            .await
            .unwrap()
            .unwrap()
            .version,
        2
    );
    assert_eq!(store.reading_list(&user).await.unwrap().len(), 1);
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pg_prepared_statements")
            .persistent(false)
            .fetch_one(&store.pool)
            .await
            .unwrap();
    assert_eq!(
        count, 4096,
        "Reading must not create or clear pooler statements"
    );
}
