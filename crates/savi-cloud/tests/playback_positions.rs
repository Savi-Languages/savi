//! HTTP tests for the per-episode resume points
//! (`GET`/`PUT /v2/playback-positions/{episodeKey}`) over the in-memory
//! store: LWW accept/reject, the finished tombstone, per-user isolation,
//! key/body validation, auth.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::json;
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
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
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

/// Episode keys may carry `/` and spaces (`ingest:<library path>`), so the
/// client percent-encodes the whole key into ONE path segment.
fn uri(key: &str) -> String {
    let enc: String = key
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("/v2/playback-positions/{enc}")
}

fn put(user: &str, key: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("PUT")
        .uri(uri(key))
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn get(user: &str, key: &str) -> Request<Body> {
    Request::builder()
        .uri(uri(key))
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn positions_require_auth() {
    let app = app();
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/v2/playback-positions/cap-1").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let res = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/v2/playback-positions/cap-1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "positionMs": 1, "updatedAtMs": 1 }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn missing_position_is_404() {
    let app = app();
    let (status, _) = send(&app, get("leon", "cap-1")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn put_then_get_roundtrips() {
    let app = app();
    let body = json!({ "positionMs": 65_000, "durationMs": 1_200_000, "updatedAtMs": 1000 });
    let (status, row) = send(&app, put("leon", "cap-1", body.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row, body);
    let (status, row) = send(&app, get("leon", "cap-1")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row, body);
}

#[tokio::test]
async fn duration_is_optional() {
    let app = app();
    let (status, row) =
        send(&app, put("leon", "cap-1", json!({ "positionMs": 9000, "updatedAtMs": 5 }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row, json!({ "positionMs": 9000, "durationMs": null, "updatedAtMs": 5 }));
}

#[tokio::test]
async fn stale_write_loses_and_returns_the_winner() {
    let app = app();
    send(&app, put("leon", "cap-1", json!({ "positionMs": 90_000, "updatedAtMs": 2000 }))).await;
    // An older device flushing late must not drag the position backwards.
    let (status, row) =
        send(&app, put("leon", "cap-1", json!({ "positionMs": 10_000, "updatedAtMs": 1000 }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["positionMs"], 90_000);
    assert_eq!(row["updatedAtMs"], 2000);
    // Ties accept, as settings do.
    let (_, row) =
        send(&app, put("leon", "cap-1", json!({ "positionMs": 91_000, "updatedAtMs": 2000 }))).await;
    assert_eq!(row["positionMs"], 91_000);
}

#[tokio::test]
async fn finished_tombstone_beats_an_older_position() {
    let app = app();
    send(&app, put("leon", "cap-1", json!({ "positionMs": 90_000, "updatedAtMs": 1000 }))).await;
    send(&app, put("leon", "cap-1", json!({ "positionMs": 0, "updatedAtMs": 3000 }))).await;
    let (_, row) =
        send(&app, put("leon", "cap-1", json!({ "positionMs": 50_000, "updatedAtMs": 2000 }))).await;
    assert_eq!(row["positionMs"], 0);
}

#[tokio::test]
async fn positions_are_per_user_and_per_episode() {
    let app = app();
    send(&app, put("leon", "cap-1", json!({ "positionMs": 10_000, "updatedAtMs": 1 }))).await;
    send(&app, put("leon", "cap-2", json!({ "positionMs": 20_000, "updatedAtMs": 1 }))).await;
    let (status, _) = send(&app, get("khalifa", "cap-1")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, row) = send(&app, get("leon", "cap-2")).await;
    assert_eq!(row["positionMs"], 20_000);
}

#[tokio::test]
async fn ingest_keys_with_slashes_and_spaces_roundtrip() {
    let app = app();
    let key = "ingest:Go! Live Your Way/Ep 3";
    let (status, _) =
        send(&app, put("leon", key, json!({ "positionMs": 7000, "updatedAtMs": 1 }))).await;
    assert_eq!(status, StatusCode::OK);
    let (status, row) = send(&app, get("leon", key)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["positionMs"], 7000);
}

#[tokio::test]
async fn rejects_bad_keys_and_bodies() {
    let app = app();
    let long = "x".repeat(513);
    let (status, _) = send(&app, put("leon", &long, json!({ "positionMs": 1, "updatedAtMs": 1 }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(&app, get("leon", "bad\nkey")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) =
        send(&app, put("leon", "cap-1", json!({ "positionMs": -1, "updatedAtMs": 1 }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &app,
        put("leon", "cap-1", json!({ "positionMs": 1, "durationMs": -5, "updatedAtMs": 1 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Missing the LWW clock is a malformed body, not a silent epoch write.
    let (status, _) = send(&app, put("leon", "cap-1", json!({ "positionMs": 1 }))).await;
    assert!(status.is_client_error());
}
