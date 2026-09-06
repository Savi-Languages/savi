use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use std::sync::Arc;
use tower::ServiceExt;
fn app() -> axum::Router {
    build_router(Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
    }))
}
async fn req(
    a: &axum::Router,
    user: &str,
    method: &str,
    path: &str,
    b: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let r = a
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("authorization", user)
                .header("content-type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}
fn item() -> serde_json::Value {
    serde_json::json!({"lang":"ja","episodeId":"netflix:1","show":"Show","episodeTitle":"Episode 1","lineStartMs":2000,"lineEndMs":4000,"lineText":"準備に手間取った","focus":"手間取る","meaning":"Took longer than expected","reason":"Useful expression","kind":"learn"})
}
#[tokio::test]
async fn interest_is_private_deduplicated_and_does_not_reset_a_review() {
    let a = app();
    let path = "/v2/watch-review";
    assert_eq!(
        req(&a, "", "POST", path, item()).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (_, first) = req(&a, "Bearer dev:a", "POST", path, item()).await;
    let id = first["id"].as_str().expect("item id");
    let rated = format!("{path}/{id}");
    assert_eq!(
        req(
            &a,
            "Bearer dev:b",
            "PUT",
            &rated,
            serde_json::json!({"rating":"good"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let (_, rated_item) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &rated,
        serde_json::json!({"rating":"good"}),
    )
    .await;
    let (_, again) = req(&a, "Bearer dev:a", "POST", path, item()).await;
    assert_eq!(again["dueAtMs"], rated_item["dueAtMs"]);
    assert_eq!(
        req(&a, "Bearer dev:a", "GET", path, serde_json::Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(
        req(&a, "Bearer dev:b", "GET", path, serde_json::Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}
#[tokio::test]
async fn rejects_invalid_cues_and_short_hover() {
    let a = app();
    let mut b = item();
    b["kind"] = "hover".into();
    b["dwellMs"] = 100.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    b["dwellMs"] = 1600.into();
    b["lineEndMs"] = 1.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn hover_requires_opt_in_and_preserves_dismissal() {
    let a = app();
    let mut b = item();
    b["kind"] = "hover".into();
    b["focus"] = "".into();
    b["dwellMs"] = 1500.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone())
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            "/v2/settings/saviSavePausedHovers",
            serde_json::json!({"value":true,"updatedAtMs":1})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, saved) = req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let path = format!("/v2/watch-review/{}", saved["id"].as_str().unwrap());
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &path,
            serde_json::json!({"rating":"dismiss"})
        )
        .await
        .1["dismissed"],
        true
    );
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .1["dismissed"],
        true
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &path,
            serde_json::json!({"rating":"restore"})
        )
        .await
        .1["dismissed"],
        false
    );
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn local_postgres_preserves_review_state_across_connections() {
    use savi_cloud::store::{PgStore, Store};
    let Ok(url) = std::env::var("SAVI_TEST_DATABASE_URL") else {
        return;
    };
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.host_str(), Some("127.0.0.1"));
    assert_eq!(parsed.path(), "/savi_feature_test");
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    let user = format!("watch-review-test-{}", uuid::Uuid::new_v4());
    let value = savi_cloud::watch_review::WatchItem {
        id: "test-line".into(),
        lang: "ja".into(),
        episode_id: "test:1".into(),
        show: "Test".into(),
        episode_title: "Test".into(),
        line_start_ms: 1000,
        line_end_ms: 2000,
        line_text: "テスト".into(),
        focus: "テスト".into(),
        meaning: "test".into(),
        reason: "test fixture".into(),
        kind: "learn".into(),
        created_at_ms: 1,
        due_at_ms: 1,
        dismissed: false,
    };
    store.watch_review_save(&user, value.clone()).await.unwrap();
    store
        .watch_review_rate(&user, &value.id, 10000, true)
        .await
        .unwrap()
        .unwrap();
    let duplicate = store.watch_review_save(&user, value.clone()).await.unwrap();
    assert!(duplicate.dismissed);
    assert_eq!(duplicate.due_at_ms, 10000);
    assert!(store
        .watch_review_rate("other-user", &value.id, 1, false)
        .await
        .unwrap()
        .is_none());
    drop(store);
    let fresh = PgStore::connect_for_tests(&url).await.unwrap();
    let rows = fresh.watch_review_list(&user).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].dismissed);
    assert_eq!(rows[0].due_at_ms, 10000);
}
