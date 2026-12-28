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
        .oneshot(
            Request::builder()
                .uri("/v2/settings")
                .body(Body::empty())
                .unwrap(),
        )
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
    let value =
        serde_json::json!({"enabled": true, "vaultPath": "Learning/Savi"});
    let (status, row) = send(
        &app,
        put(
            "leon",
            "audioSync",
            serde_json::json!({"value": value, "updatedAtMs": 100}),
        ),
    )
    .await;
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
    let newer =
        serde_json::json!({"value": {"v": "newer"}, "updatedAtMs": 200});
    let stale =
        serde_json::json!({"value": {"v": "stale"}, "updatedAtMs": 100});
    let tie = serde_json::json!({"value": {"v": "tie"}, "updatedAtMs": 200});

    send(&app, put("leon", "k", newer)).await;

    // Stale write loses, and the response is the WINNING row (converges).
    let (status, row) = send(&app, put("leon", "k", stale)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        row["value"]["v"], "newer",
        "stale write must not apply: {row}"
    );
    assert_eq!(
        row["version"], 1,
        "rejected write must not bump the version"
    );

    // Equal timestamp accepts (ties are fine for two builders' devices).
    let (_, row) = send(&app, put("leon", "k", tie)).await;
    assert_eq!(row["value"]["v"], "tie");
    assert_eq!(row["version"], 2);
}

#[tokio::test]
async fn settings_are_per_user() {
    let app = app();
    send(
        &app,
        put(
            "leon",
            "audioSync",
            serde_json::json!({"value": {"enabled": true}, "updatedAtMs": 1}),
        ),
    )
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
    let (status, _) = send(
        &app,
        put(
            "leon",
            "bad%20key!",
            serde_json::json!({"value": 1, "updatedAtMs": 1}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let big = "x".repeat(17 * 1024);
    let (status, _) = send(
        &app,
        put(
            "leon",
            "ok-key",
            serde_json::json!({"value": big, "updatedAtMs": 1}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// A DOTTED top-level key does not come back under the key it was written with.
///
/// SV-16 stores a value as one row per scalar leaf, keyed by dotted path, and
/// regroups leaves by their FIRST dotted segment. So `privacy.captureConsent`
/// writes leaves under the top key `privacy` and reads back nested — a client
/// asking for `settings["privacy.captureConsent"]` finds nothing at all.
///
/// That is exactly how the capture-consent disclosure came to reappear on every
/// startup: the write succeeded, the read looked in a place that never exists,
/// so the account always read as "never accepted" (founder report). Pinned here
/// because it is a property of the STORE, and the client-side test that faked
/// this endpoint could not see it — it asserted the shape its author assumed.
#[tokio::test]
async fn a_dotted_top_level_key_reads_back_nested_not_flat() {
    let app = app();
    let value =
        serde_json::json!({"acceptedAtMs": 1_700_000_000_000i64, "version": 1});

    let (status, _) = send(
        &app,
        put(
            "leon",
            "privacy.captureConsent",
            serde_json::json!({"value": value, "updatedAtMs": 100}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, all) = send(&app, get("leon")).await;
    assert!(
        all["settings"]["privacy.captureConsent"].is_null(),
        "the dotted key is NOT a key of the settings map: {all}"
    );
    assert_eq!(
        all["settings"]["privacy"]["value"]["captureConsent"], value,
        "it landed nested under its first segment instead: {all}"
    );
}

/// The flat key the consent record actually uses round-trips intact, including
/// a millisecond timestamp — which must come back a NUMBER, since the client
/// rejects the record (and re-asks) if the type changed in the store.
#[tokio::test]
async fn the_capture_consent_record_roundtrips_under_a_flat_key() {
    let app = app();
    let value =
        serde_json::json!({"acceptedAtMs": 1_786_000_000_000i64, "version": 1});

    let (status, _) = send(
        &app,
        put(
            "leon",
            "captureConsent",
            serde_json::json!({"value": value, "updatedAtMs": 100}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, all) = send(&app, get("leon")).await;
    let stored = &all["settings"]["captureConsent"]["value"];
    assert_eq!(
        stored, &value,
        "read back under the key it was written with: {all}"
    );
    assert!(
        stored["acceptedAtMs"].is_i64(),
        "still a number, not text: {stored}"
    );
    assert_eq!(stored["version"], 1);
}
