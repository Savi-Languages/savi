//! `/v2/api-keys` CRUD over the in-memory store (SV-30).
//!
//! These are the USER'S own third-party keys (OpenSubtitles today) — raw key
//! readback to the owner is deliberate (the extension's subtitle fallback
//! consumes it), unlike Savi's own provider keys which never leave the server.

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
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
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
    let body = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, body)
}

fn req(method: &str, uri: &str, user: &str, body: Option<serde_json::Value>) -> Request<Body> {
    let builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"));
    match body {
        Some(v) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

fn add_key(provider: &str, key: &str, label: &str) -> serde_json::Value {
    json!({ "provider": provider, "key": key, "label": label })
}

#[tokio::test]
async fn api_keys_require_auth() {
    let res = app()
        .oneshot(Request::builder().uri("/v2/api-keys").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn add_list_delete_round_trip() {
    let app = app();
    let (status, created) = send(
        &app,
        req("POST", "/v2/api-keys", "leon", Some(add_key("opensubtitles", "abc123", "personal"))),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {created}");
    assert_eq!(created["provider"], "opensubtitles");
    assert_eq!(created["key"], "abc123", "raw key returns to its owner");
    assert_eq!(created["label"], "personal");
    assert_eq!(created["exhaustedUntilMs"], 0);
    let id = created["id"].as_str().expect("server-assigned id").to_string();

    let (status, listed) =
        send(&app, req("GET", "/v2/api-keys?provider=opensubtitles", "leon", None)).await;
    assert_eq!(status, StatusCode::OK, "body: {listed}");
    let keys = listed["keys"].as_array().unwrap();
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0]["id"].as_str().unwrap(), id);

    let (status, ok) = send(&app, req("DELETE", &format!("/v2/api-keys/{id}"), "leon", None)).await;
    assert_eq!(status, StatusCode::OK, "body: {ok}");
    assert_eq!(ok["ok"], true);

    let (_, listed) = send(&app, req("GET", "/v2/api-keys", "leon", None)).await;
    assert!(listed["keys"].as_array().unwrap().is_empty(), "body: {listed}");
}

#[tokio::test]
async fn keys_list_oldest_first() {
    let app = app();
    let (_, first) = send(
        &app,
        req("POST", "/v2/api-keys", "leon", Some(add_key("opensubtitles", "first", "a"))),
    )
    .await;
    // created_at_ms is server-stamped at millisecond grain — space the adds
    // so "oldest first" is observable rather than a same-instant tie.
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let (_, second) = send(
        &app,
        req("POST", "/v2/api-keys", "leon", Some(add_key("opensubtitles", "second", "b"))),
    )
    .await;
    let (_, listed) = send(&app, req("GET", "/v2/api-keys", "leon", None)).await;
    let keys = listed["keys"].as_array().unwrap();
    assert_eq!(keys.len(), 2);
    // Rotation starts from the oldest key, so the list is insertion-ordered.
    assert_eq!(keys[0]["id"], first["id"]);
    assert_eq!(keys[1]["id"], second["id"]);
}

#[tokio::test]
async fn keys_are_user_isolated() {
    let app = app();
    let (_, created) = send(
        &app,
        req("POST", "/v2/api-keys", "leon", Some(add_key("opensubtitles", "abc123", "x"))),
    )
    .await;
    let id = created["id"].as_str().unwrap();

    let (_, listed) = send(&app, req("GET", "/v2/api-keys", "khalifa", None)).await;
    assert!(listed["keys"].as_array().unwrap().is_empty(), "body: {listed}");

    let (status, _) =
        send(&app, req("DELETE", &format!("/v2/api-keys/{id}"), "khalifa", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "a foreign key must read as absent");

    let (_, still) = send(&app, req("GET", "/v2/api-keys", "leon", None)).await;
    assert_eq!(still["keys"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn add_validates_provider_key_and_label() {
    let app = app();
    let cases = [
        add_key("imdb", "abc123", "x"),
        add_key("opensubtitles", "", "x"),
        add_key("opensubtitles", "   ", "x"),
        add_key("opensubtitles", &"k".repeat(201), "x"),
        add_key("opensubtitles", "abc123", &"l".repeat(65)),
    ];
    for body in cases {
        let (status, res) = send(&app, req("POST", "/v2/api-keys", "leon", Some(body.clone()))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "accepted: {body} → {res}");
    }
}

#[tokio::test]
async fn delete_of_unknown_key_is_404() {
    let (status, _) = send(&app(), req("DELETE", "/v2/api-keys/nope", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
