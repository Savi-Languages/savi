#[cfg(feature = "postgres")]
use super::fixtures::{app, app_with_store, item, req};
#[cfg(feature = "postgres")]
use super::postgres_state::migrated_test_store;
#[cfg(feature = "postgres")]
use super::shelf_contract::check_shelf;
use super::*;

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_review_shelf_reads_and_refreshes_private_pages() {
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let store = Arc::new(store);
    let owner = format!("shelf-{}", uuid::Uuid::new_v4());
    let app = app_with_store(store, None);
    check_shelf(app.clone(), &owner).await;

    // Mix a current capture with a library from before the shelf migration.
    let user = format!("Bearer dev:{owner}");
    let mut source = item();
    source["kind"] = "bookmark".into();
    source["episodeTitle"] = "Cold shelf".into();
    source["episodeId"] = "legacy-batch".into();
    source["focus"] = "".into();
    let (_, seed) = req(&app, &user, "POST", "/v2/watch-review", source).await;
    let seed_id = seed["id"].as_str().unwrap();
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    use sqlx::Connection;
    sqlx::query(
        "INSERT INTO watch_review(user_id,id,payload,due_at_ms)
         SELECT $1, 'old-' || i, ($2::jsonb ||
           jsonb_build_object('id','old-' || i))::text, $3
         FROM generate_series(1,4096) i",
    )
    .bind(&owner)
    .bind(seed.to_string())
    .bind(seed["dueAtMs"].as_i64().unwrap())
    .execute(&mut db)
    .await
    .unwrap();
    let path = "/v2/watch-review/episodes?lang=ja&q=cold";
    let nil = serde_json::Value::Null;
    // Another device is grading an unindexed card. The page must remain
    // readable while that writer holds its lock.
    let mut writer = db.begin().await.unwrap();
    sqlx::query(
        "SELECT id FROM watch_review WHERE user_id=$1 AND id='old-1' \
         FOR UPDATE",
    )
    .bind(&owner)
    .execute(&mut *writer)
    .await
    .unwrap();
    let (status, ready) = tokio::time::timeout(
        std::time::Duration::from_secs(25),
        req(&app, &user, "GET", path, nil.clone()),
    )
    .await
    .expect("first page waited for the writer");
    assert_eq!(status, StatusCode::OK, "{ready}");
    assert_eq!(ready["preparing"], false);
    assert_eq!(ready["items"], serde_json::json!([]));
    assert_eq!(ready["episodes"][0]["ready"], 4097);
    let action = savi_cloud::watch_review::WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: "old-1".into(),
        action: "dismiss".into(),
        at_ms: savi_core::event::now_ms(),
    };
    sqlx::query(
        "INSERT INTO watch_review_actions(user_id,id,item_id,payload)
         VALUES($1,$2,$3,$4)",
    )
    .bind(&owner)
    .bind(action.id.to_string())
    .bind(&action.item_id)
    .bind(serde_json::to_string(&action).unwrap())
    .execute(&mut *writer)
    .await
    .unwrap();
    writer.commit().await.unwrap();
    let rate = format!("/v2/watch-review/{seed_id}");
    let (status, graded) = req(
        &app,
        &user,
        "PUT",
        &rate,
        serde_json::json!({"rating":"episode_good"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{graded}");
    let (_, after) = req(&app, &user, "GET", path, nil).await;
    assert_eq!(after["episodes"][0]["ready"], 4095);
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_cold_shelf_reuses_projections_between_private_pages() {
    use serde_json::{json, Value};
    use sqlx::Connection;
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let store = Arc::new(store);
    let app = app_with_store(store, None);
    let owner = format!("cold-{}", uuid::Uuid::new_v4());
    let other = format!("cold-{}", uuid::Uuid::new_v4());
    let auth = format!("Bearer dev:{owner}");
    let other_auth = format!("Bearer dev:{other}");
    let mut source = item();
    source["kind"] = json!("bookmark");
    source["focus"] = json!("");
    let (status, seed) =
        req(&app, &auth, "POST", "/v2/watch-review", source).await;
    assert_eq!(status, StatusCode::OK, "{seed}");

    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    let mut backfill_lock = db.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(0x5341_5649_5256_5701_i64)
        .execute(&mut *backfill_lock)
        .await
        .unwrap();
    let mut fixture =
        sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    for (account, count, prefix) in [(&owner, 257, "A"), (&other, 1, "B")] {
        // The first two page results are in different id-ordered batches.
        sqlx::query(
            "INSERT INTO watch_review(user_id,id,payload,due_at_ms)
             SELECT $1, key, ($2::jsonb || jsonb_build_object(
               'id', key, 'episodeId', key, 'episodeTitle',
               'Cold ' || $5::text || ' ' || lpad(
                 (CASE WHEN i = 257 THEN 0 ELSE i END)::text, 3, '0')
             ))::text, $3
             FROM generate_series(1,$4) i
             CROSS JOIN LATERAL (SELECT 'cold-' ||
               lpad(i::text, 3, '0') AS key) k",
        )
        .bind(account)
        .bind(seed.to_string())
        .bind(seed["dueAtMs"].as_i64().unwrap())
        .bind(count)
        .bind(prefix)
        .execute(&mut fixture)
        .await
        .unwrap();
    }
    // Count bytes in legacy bodies eligible for transfer during the fallback.
    const LEGACY_BYTES: &str = "SELECT COALESCE(SUM(octet_length(payload)), 0)
         FROM watch_review WHERE user_id=$1 AND shelf->'lineStartMs' IS NULL";
    let before: i64 = sqlx::query_scalar(LEGACY_BYTES)
        .bind(&owner)
        .fetch_one(&mut fixture)
        .await
        .unwrap();
    assert!(before > 0);
    let path = "/v2/watch-review/episodes?lang=ja&q=cold&limit=1";
    let mut blocker = fixture.begin().await.unwrap();
    sqlx::query("LOCK TABLE watch_review IN SHARE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let (status, blocked) = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        req(&app, &auth, "GET", path, Value::Null),
    )
    .await
    .expect("shelf page waited for the table lock");
    assert_eq!(status, StatusCode::OK, "{blocked}");
    assert_eq!(blocked["episodes"][0]["title"], "Cold A 000");
    assert!(blocked["next"].is_string());
    let blocked_bytes: i64 = sqlx::query_scalar(LEGACY_BYTES)
        .bind(&owner)
        .fetch_one(&mut *blocker)
        .await
        .unwrap();
    assert_eq!(blocked_bytes, before);
    blocker.rollback().await.unwrap();

    let (status, first) = req(&app, &auth, "GET", path, Value::Null).await;
    assert_eq!(blocked["next"], first["next"]);
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["episodes"][0]["title"], "Cold A 000");
    assert_eq!(first["episodes"].as_array().unwrap().len(), 1);
    let after = first["next"].as_str().unwrap();
    let remaining: i64 = sqlx::query_scalar(LEGACY_BYTES)
        .bind(&owner)
        .fetch_one(&mut fixture)
        .await
        .unwrap();
    assert_eq!(remaining, 0, "legacy body bytes eligible for page two");
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("after", after)
        .finish();
    let path_after = format!("{path}&{query}");
    let (status, second) =
        req(&app, &auth, "GET", &path_after, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{second}");
    assert_eq!(second["episodes"][0]["title"], "Cold A 001");
    assert_eq!(second["episodes"].as_array().unwrap().len(), 1);
    assert_ne!(first["episodes"][0]["key"], second["episodes"][0]["key"]);

    let (status, private) =
        req(&app, &other_auth, "GET", path, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{private}");
    assert_eq!(private["episodes"][0]["title"], "Cold B 001");
    assert!(private["next"].is_null());
    backfill_lock.rollback().await.unwrap();
}
