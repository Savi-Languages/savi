//! HTTP tests for the mutable settings endpoints (`GET /v2/settings`,
//! `PUT /v2/settings/{key}`) over the in-memory store: LWW accept/reject,
//! per-user isolation, key/size validation, auth.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};

fn app() -> axum::Router {
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        distribution_cache: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        shows: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
    });
    build_router(state)
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let json = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, json)
}

fn put(user: &str, key: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("PUT")
        .uri(format!("/v2/settings/{key}"))
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn get(user: &str) -> Request<Body> {
    Request::builder()
        .uri("/v2/settings")
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn settings_require_auth() {
    let app = app();
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/v2/settings").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let res = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v2/settings/audioSync")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"value":{},"updatedAtMs":1}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn put_then_get_roundtrips() {
    let app = app();
    let value = serde_json::json!({"enabled": true, "vaultPath": "Learning/Savi"});
    let (status, row) =
        send(&app, put("leon", "audioSync", serde_json::json!({"value": value, "updatedAtMs": 100}))).await;
    assert_eq!(status, StatusCode::OK, "body: {row}");
    assert_eq!(row["value"], value);
    assert_eq!(row["version"], 1);
    assert_eq!(row["updatedAtMs"], 100);

    let (status, all) = send(&app, get("leon")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(all["settings"]["audioSync"]["value"], value);
}

#[tokio::test]
async fn lww_rejects_stale_and_accepts_newer_and_ties() {
    let app = app();
    let newer = serde_json::json!({"value": {"v": "newer"}, "updatedAtMs": 200});
    let stale = serde_json::json!({"value": {"v": "stale"}, "updatedAtMs": 100});
    let tie = serde_json::json!({"value": {"v": "tie"}, "updatedAtMs": 200});

    send(&app, put("leon", "k", newer)).await;

    // Stale write loses, and the response is the WINNING row (converges).
    let (status, row) = send(&app, put("leon", "k", stale)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["value"]["v"], "newer", "stale write must not apply: {row}");
    assert_eq!(row["version"], 1, "rejected write must not bump the version");

    // Equal timestamp accepts (ties are fine for two builders' devices).
    let (_, row) = send(&app, put("leon", "k", tie)).await;
    assert_eq!(row["value"]["v"], "tie");
    assert_eq!(row["version"], 2);
}

#[tokio::test]
async fn settings_are_per_user() {
    let app = app();
    send(&app, put("leon", "audioSync", serde_json::json!({"value": {"enabled": true}, "updatedAtMs": 1})))
        .await;

    let (_, khalifas) = send(&app, get("khalifa")).await;
    assert!(
        khalifas["settings"].as_object().unwrap().is_empty(),
        "khalifa must not see leon's settings: {khalifas}"
    );
}

#[tokio::test]
async fn rejects_bad_keys_and_oversized_values() {
    let app = app();
    // Path-segment keys can't contain '/', so probe other junk.
    let (status, _) =
        send(&app, put("leon", "bad%20key!", serde_json::json!({"value": 1, "updatedAtMs": 1}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let big = "x".repeat(17 * 1024);
    let (status, _) =
        send(&app, put("leon", "ok-key", serde_json::json!({"value": big, "updatedAtMs": 1}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
