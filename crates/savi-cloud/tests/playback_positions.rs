//! HTTP tests for the per-episode resume points
//! (`GET`/`PUT /v2/playback-positions/{episodeKey}`) over the in-memory
//! store: LWW accept/reject, the finished tombstone, per-user isolation,
//! key (sha-256 hex) / body validation, clock clamp, auth.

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
        coverage_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

async fn send(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, serde_json::Value) {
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

/// The client sends the SHA-256 hex of the episode's durable identity.
fn key(identity: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(identity.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn uri(key: &str) -> String {
    format!("/v2/playback-positions/{key}")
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
    let k = key("cap-1");
    let res = app
        .clone()
        .oneshot(Request::builder().uri(uri(&k)).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let res = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(uri(&k))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "positionMs": 1, "updatedAtMs": 1 }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn missing_position_is_200_null_not_404() {
    // A 404 must mean "no such route" — it is how a client notices the
    // endpoint isn't deployed, instead of silently reading "nothing saved".
    let app = app();
    let (status, body) = send(&app, get("leon", &key("cap-1"))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::Value::Null);
}

#[tokio::test]
async fn put_then_get_roundtrips() {
    let app = app();
    let k = key("cap-1");
    let body = json!({
        "positionMs": 65_000,
        "durationMs": 1_200_000,
        "updatedAtMs": 1000
    });
    let (status, row) = send(&app, put("leon", &k, body.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row, body);
    let (status, row) = send(&app, get("leon", &k)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row, body);
}

#[tokio::test]
async fn duration_is_optional() {
    let app = app();
    let (status, row) = send(
        &app,
        put(
            "leon",
            &key("cap-1"),
            json!({ "positionMs": 9000, "updatedAtMs": 5 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        row,
        json!({ "positionMs": 9000, "durationMs": null, "updatedAtMs": 5 })
    );
}

#[tokio::test]
async fn stale_write_loses_and_returns_the_winner() {
    let app = app();
    let k = key("cap-1");
    send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 90_000, "updatedAtMs": 2000 }),
        ),
    )
    .await;
    // An older device flushing late must not drag the position backwards.
    let (status, row) = send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 10_000, "updatedAtMs": 1000 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["positionMs"], 90_000);
    assert_eq!(row["updatedAtMs"], 2000);
    // Ties accept, as settings do.
    let (_, row) = send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 91_000, "updatedAtMs": 2000 }),
        ),
    )
    .await;
    assert_eq!(row["positionMs"], 91_000);
}

#[tokio::test]
async fn finished_tombstone_beats_an_older_position() {
    let app = app();
    let k = key("cap-1");
    send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 90_000, "updatedAtMs": 1000 }),
        ),
    )
    .await;
    send(
        &app,
        put("leon", &k, json!({ "positionMs": 0, "updatedAtMs": 3000 })),
    )
    .await;
    let (_, row) = send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 50_000, "updatedAtMs": 2000 }),
        ),
    )
    .await;
    assert_eq!(row["positionMs"], 0);
}

#[tokio::test]
async fn a_future_clock_is_clamped_to_the_server_clock() {
    // A device whose clock reads 2100 must not pin the row forever.
    let app = app();
    let k = key("cap-1");
    let (_, row) = send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 5000, "updatedAtMs": i64::MAX }),
        ),
    )
    .await;
    let now = savi_core::event::now_ms();
    let stored = row["updatedAtMs"].as_i64().unwrap();
    assert!(
        stored <= now && now - stored < 60_000,
        "stored {stored}, now {now}"
    );
    // A normal write a moment later wins.
    let (_, row) = send(
        &app,
        put(
            "leon",
            &k,
            json!({ "positionMs": 9000, "updatedAtMs": now + 1000 }),
        ),
    )
    .await;
    assert_eq!(row["positionMs"], 9000);
}

#[tokio::test]
async fn positions_are_per_user_and_per_episode() {
    let app = app();
    send(
        &app,
        put(
            "leon",
            &key("cap-1"),
            json!({ "positionMs": 10_000, "updatedAtMs": 1 }),
        ),
    )
    .await;
    send(
        &app,
        put(
            "leon",
            &key("cap-2"),
            json!({ "positionMs": 20_000, "updatedAtMs": 1 }),
        ),
    )
    .await;
    let (_, body) = send(&app, get("khalifa", &key("cap-1"))).await;
    assert_eq!(body, serde_json::Value::Null);
    let (_, row) = send(&app, get("leon", &key("cap-2"))).await;
    assert_eq!(row["positionMs"], 20_000);
}

#[tokio::test]
async fn rejects_anything_but_a_sha256_hex_key() {
    let app = app();
    let ok = json!({ "positionMs": 1, "updatedAtMs": 1 });
    for bad in [
        "cap-1".to_string(),
        "ingest:Show%2FEp%201".to_string(),
        key("cap-1").to_uppercase(),
        format!("{}0", key("cap-1")),
        key("cap-1")[..63].to_string(),
    ] {
        let (status, _) = send(&app, put("leon", &bad, ok.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        let (status, _) = send(&app, get("leon", &bad)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn rejects_bad_bodies() {
    let app = app();
    let k = key("cap-1");
    for body in [
        json!({ "positionMs": -1, "updatedAtMs": 1 }),
        json!({ "positionMs": 1, "durationMs": -5, "updatedAtMs": 1 }),
        json!({ "positionMs": 1, "updatedAtMs": -1 }),
    ] {
        let (status, _) = send(&app, put("leon", &k, body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    }
    // Missing the LWW clock is a malformed body, not a silent epoch write.
    let (status, _) =
        send(&app, put("leon", &k, json!({ "positionMs": 1 }))).await;
    assert!(status.is_client_error());
}
