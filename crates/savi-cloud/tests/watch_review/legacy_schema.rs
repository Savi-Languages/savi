#[cfg(feature = "postgres")]
use super::fixtures::{app_with_store, item, req};
#[cfg(feature = "postgres")]
use super::postgres_state::{is_watch_review_ci_database, migrated_test_store};
use super::*;

#[cfg(feature = "postgres")]
#[tokio::test]
async fn review_indexes_upgrade_without_conflating_legacy_text() {
    use savi_cloud::store::PgStore;
    use sqlx::Connection;
    let Ok(url) = review_database::isolated_database_url().await else {
        return;
    };
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    // Recreate the earlier preview in this test's empty, private database.
    sqlx::raw_sql(
        "DROP INDEX watch_review_point, watch_review_source_text;
         CREATE INDEX watch_review_point ON watch_review
            (user_id,(payload::jsonb->'learningPoint'->>'id'));
         CREATE INDEX watch_review_source_text ON watch_review
            (user_id,(md5(payload::jsonb->>'lineText')));
         DELETE FROM schema_migrations WHERE name IN
            ('0041_review_index_json.sql','0042_review_point.sql',
             '0043_review_source_text.sql')",
    )
    .execute(&mut db)
    .await
    .unwrap();
    store.migrate().await.unwrap();
    let indexes: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_indexes WHERE tablename='watch_review'
         AND indexname IN ('watch_review_point','watch_review_source_text')
         AND indexdef LIKE '%review_index_json%'",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(indexes, 2);
    for (id, text) in [("nul", "a\0b"), ("literal", r"a\u0000b")] {
        sqlx::query(
            "INSERT INTO watch_review(user_id,id,payload,due_at_ms)
             VALUES ('test',$1,$2,1)",
        )
        .bind(id)
        .bind(serde_json::json!({"lineText": text}).to_string())
        .execute(&mut db)
        .await
        .unwrap();
    }
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM watch_review WHERE user_id='test'
         AND md5(public.review_index_json(payload)->>'lineText')=md5($1)
         AND public.review_index_json(payload)->>'lineText'=$1",
    )
    .bind(r"a\u0000b")
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(ids, ["literal"]);
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_legacy_capture_round_trips_text_and_finds_case_folded_titles()
{
    use serde_json::json;
    use sqlx::Connection;
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let store = Arc::new(store);
    let app = app_with_store(store, None);
    let owner = format!("unicode-{}", uuid::Uuid::new_v4());
    let auth = format!("Bearer dev:{owner}");
    let mut source = item();
    source["show"] = json!("ΝΙΚΟΣ");
    source["episodeTitle"] = json!("Before\u{1}\0after");
    source["lineText"] = json!("本\0を読む。");
    source["context"] = json!(["context\0line"]);
    source["focus"] = json!("本\0");
    let (status, saved) =
        req(&app, &auth, "POST", "/v2/watch-review", source).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["lineText"], "本\0を読む。");
    assert_eq!(saved["context"][0], "context\0line");
    assert_eq!(saved["focus"], "本\0");
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    for text in ["a\0b", r"a\u0000b", "a\u{1}b", "a\\\0b", "ab"] {
        let (encoded, plain): (String, Option<String>) = sqlx::query_as(
            "SELECT label,public.review_job_label(label) FROM \
             (SELECT public.review_index_json($1)->>'lineText' AS label) s",
        )
        .bind(json!({"lineText": text}).to_string())
        .fetch_one(&mut db)
        .await
        .unwrap();
        let expected = text
            .replace('\u{1}', "\u{1}\u{2}")
            .replace('\0', "\u{1}\u{1}");
        assert_eq!(encoded, expected);
        assert_eq!(plain.as_deref(), (!text.contains('\0')).then_some(text));
    }
    // Old captures and projections created by the initial PR must both refresh.
    sqlx::query("UPDATE watch_review SET shelf='{}'::jsonb WHERE user_id=$1")
        .bind(&owner)
        .execute(&mut db)
        .await
        .unwrap();
    let shelf = "/v2/watch-review/episodes?lang=ja";
    for q in ["ΝΙΚΟΣ", "νικος", "νικοσ"] {
        let term = url::form_urlencoded::byte_serialize(q.as_bytes())
            .collect::<String>();
        let (status, page) = req(
            &app,
            &auth,
            "GET",
            &format!("{shelf}&q={term}"),
            json!(null),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        let episode = &page["episodes"][0];
        assert_eq!(episode["title"], "Before\u{1}\0after");
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("show", episode["show"].as_str().unwrap())
            .append_pair("episode", episode["key"].as_str().unwrap())
            .finish();
        let (_, page) =
            req(&app, &auth, "GET", &format!("{shelf}&{query}"), json!(null))
                .await;
        assert_eq!(page["items"][0], saved);
    }
    let path = format!("/v2/watch-review/{}", saved["id"].as_str().unwrap());
    let (status, graded) = req(
        &app,
        &auth,
        "PUT",
        &path,
        json!({"rating":"good","history":{"at":10,"direction":"reading"}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{graded}");
    let (status, rated) = req(
        &app,
        &auth,
        "PUT",
        &path,
        json!({"rating":"already_known","actionId":uuid::Uuid::new_v4()}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rated}");
    assert_eq!(rated["focus"], "本\0");
    assert_eq!(rated["feedback"], "already_known");
    let (_, list) =
        req(&app, &auth, "GET", "/v2/watch-review", json!(null)).await;
    assert_eq!(list["items"][0], rated);
    let actions: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM learning_actions WHERE user_id=$1",
    )
    .bind(&owner)
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(actions, 0);
    let words: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM review_vocabulary WHERE user_id=$1",
    )
    .bind(&owner)
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(words, 0);
}

#[cfg(feature = "postgres")]
#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn postgres_untimed_duplicate_keeps_legacy_schedule() {
    use serde_json::json;
    use sqlx::Connection;

    let url = std::env::var("SAVI_WATCH_REVIEW_TEST_DATABASE_URL")
        .expect("isolated database required");
    let port = std::env::var("SAVI_WATCH_REVIEW_TEST_PORT")
        .expect("isolated database port required");
    assert!(
        is_watch_review_ci_database(&url, &port),
        "Watch Review requires the isolated CI PostgreSQL endpoint"
    );
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    let app = app_with_store(Arc::new(store), None);
    let owner = format!("untimed-{}", uuid::Uuid::new_v4());
    let auth = format!("Bearer dev:{owner}");
    let path = "/v2/watch-review";
    let mut capture = item();
    capture["textTiming"] = json!("untimed");
    capture["lineStartMs"] = json!(0);
    capture["lineEndMs"] = json!(0);
    let (status, mut legacy) =
        req(&app, &auth, "POST", path, capture.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    legacy["id"] = json!("older-id");
    legacy["lineText"] = json!("\u{3000}準備に手間取った\t");
    legacy["focus"] = json!(" 手間取る ");
    legacy["meaning"] = json!("Ordinary legacy meaning");
    let due = legacy["dueAtMs"].as_i64().unwrap();
    sqlx::query(
        "UPDATE watch_review SET id='older-id', payload=$2 \
         WHERE user_id=$1",
    )
    .bind(&owner)
    .bind(legacy.to_string())
    .execute(&mut db)
    .await
    .unwrap();

    let (status, rated) = req(
        &app,
        &auth,
        "PUT",
        &format!("{path}/older-id"),
        json!({"rating":"good"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rated}");
    let (status, duplicate) =
        req(&app, &auth, "POST", path, capture.clone()).await;
    assert_eq!(status, StatusCode::OK, "{duplicate}");
    assert_eq!(duplicate["id"], "older-id");
    assert!(rated["schedule"].is_object());
    assert_eq!(duplicate["schedule"], rated["schedule"]);
    assert_eq!(duplicate["meaning"], "Ordinary legacy meaning");

    sqlx::query(
        "INSERT INTO watch_review(user_id,id,payload,due_at_ms) \
         SELECT $1, 'other-' || i, ($2::jsonb || jsonb_build_object( \
           'id','other-' || i,'episodeId','other-' || i))::text, $3 \
         FROM generate_series(1,128) i",
    )
    .bind(&owner)
    .bind(legacy.to_string())
    .bind(due)
    .execute(&mut db)
    .await
    .unwrap();
    // An undecodable action on another item trips account-wide replay.
    sqlx::query(
        "INSERT INTO watch_review_actions(user_id,id,item_id,payload) \
         SELECT $1, id::text, 'other-' || i, CASE WHEN i=128 THEN '{}' \
           ELSE jsonb_build_object('id', id, 'itemId', 'other-' || i, \
             'action', 'dismiss', 'atMs', 1)::text END \
         FROM (SELECT i, gen_random_uuid() AS id \
               FROM generate_series(1,128) i) AS history",
    )
    .bind(&owner)
    .execute(&mut db)
    .await
    .unwrap();
    let (status, after_growth) =
        req(&app, &auth, "POST", path, capture.clone()).await;
    assert_eq!(status, StatusCode::OK, "{after_growth}");
    assert_eq!(after_growth, duplicate);

    // The same legacy row can also contain a NUL in the stored JSON text.
    legacy["meaning"] = json!("Legacy\0meaning");
    sqlx::query(
        "UPDATE watch_review SET payload=$2 WHERE user_id=$1 AND id='older-id'",
    )
    .bind(&owner)
    .bind(legacy.to_string())
    .execute(&mut db)
    .await
    .unwrap();
    let (status, with_nul) = req(&app, &auth, "POST", path, capture).await;
    assert_eq!(status, StatusCode::OK, "{with_nul}");
    let mut expected = duplicate;
    expected["meaning"] = legacy["meaning"].clone();
    assert_eq!(with_nul, expected);
}
