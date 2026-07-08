//! End-to-end HTTP tests over the in-memory store (no Postgres). Proves the
//! cloud's sync + Level-2 projection + JWT auth, with the real Japanese
//! analyzer doing lemmatization server-side.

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
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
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

fn post(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn read_endpoints_require_auth() {
    let res = app()
        .oneshot(Request::builder().uri("/v2/words/ja/report").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn ingest_then_report_projects_in_the_cloud() {
    let app = app();
    // 黙秘 heard twice (→ word box); 容疑者 flagged (→ word box).
    let batch = serde_json::json!({
        "encounters": [
            {"id":"e1","lang":"ja","surface":"黙秘","reading":null,"pos":null,"source":null,"occurredAtMs":1000,"createdAtMs":1000},
            {"id":"e2","lang":"ja","surface":"黙秘","reading":null,"pos":null,"source":null,"occurredAtMs":2000,"createdAtMs":2000}
        ],
        "actions": [
            {"id":"a1","kind":"flagged","lang":"ja","lemma":"容疑者","pos":null,"source":null,"intervalDays":null,"occurredAtMs":1500,"createdAtMs":1500}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["stored"], 3);

    let (status, report) = send(&app, get("/v2/words/ja/report")).await;
    assert_eq!(status, StatusCode::OK, "body: {report}");
    let box_lemmas: Vec<&str> = report["wordBox"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["lemma"].as_str().unwrap())
        .collect();
    assert!(box_lemmas.contains(&"黙秘"), "wordBox: {report}");
    assert!(box_lemmas.contains(&"容疑者"), "wordBox: {report}");
}

#[tokio::test]
async fn mark_known_writes_to_the_cloud_and_excludes_from_report() {
    let app = app();
    // Hear 黙秘 once (would be "new"), then mark it known via the web write path.
    let batch = serde_json::json!({
        "encounters": [{"id":"e1","lang":"ja","surface":"黙秘","reading":null,"pos":null,"source":null,"occurredAtMs":1000,"createdAtMs":1000}],
        "actions": []
    });
    send(&app, post("/v2/events", batch)).await;

    let (status, ok) = send(&app, post("/v2/words/mark-known", serde_json::json!({"lang":"ja","lemma":"黙秘"}))).await;
    assert_eq!(status, StatusCode::OK, "body: {ok}");

    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let new: Vec<&str> =
        report["new"].as_array().unwrap().iter().filter_map(|s| s["lemma"].as_str()).collect();
    assert!(!new.contains(&"黙秘"), "marked-known must be excluded from the report: {report}");
}

#[tokio::test]
async fn buckets_include_known_which_the_report_excludes() {
    let app = app();
    // 黙秘 heard once then marked known (→ known); 容疑者 flagged (→ word_box).
    let batch = serde_json::json!({
        "encounters": [{"id":"e1","lang":"ja","surface":"黙秘","reading":null,"pos":null,"source":null,"occurredAtMs":1000,"createdAtMs":1000}],
        "actions": [{"id":"a1","kind":"flagged","lang":"ja","lemma":"容疑者","pos":null,"source":null,"intervalDays":null,"occurredAtMs":1500,"createdAtMs":1500}]
    });
    send(&app, post("/v2/events", batch)).await;
    send(&app, post("/v2/words/mark-known", serde_json::json!({"lang":"ja","lemma":"黙秘"}))).await;

    // buckets is Known-inclusive: 黙秘 → known, 容疑者 → word_box.
    let (status, body) = send(&app, get("/v2/words/ja/buckets")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["buckets"]["黙秘"], "known", "known lemma appears in buckets: {body}");
    assert_eq!(body["buckets"]["容疑者"], "word_box", "word_box lemma present: {body}");

    // The same known lemma is absent from /report (New/WordBox only) — the gap
    // that made a Known-inclusive endpoint necessary for SV-13.
    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let report_lemmas: Vec<&str> = report["new"]
        .as_array()
        .unwrap()
        .iter()
        .chain(report["wordBox"].as_array().unwrap().iter())
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(!report_lemmas.contains(&"黙秘"), "known excluded from report: {report}");
}

// (Pull endpoint removed — sync is push-only; clients read words from the
// cloud's report endpoint, covered above.)

#[tokio::test]
async fn heard_text_tokenizes_in_the_cloud_and_feeds_the_report() {
    let app = app();
    // A Drive-sourced episode on web: the client sends the LINE TEXT; the cloud
    // tokenizes it with the JA analyzer and records exposures.
    let (status, body) = send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "ja",
                "text": "黙秘 黙秘",
                "source": "episode:Show/Ep1:line:3",
                "occurredAtMs": 1000
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert!(body["lemmas"].as_i64().unwrap() >= 1, "tokenized something: {body}");

    // Hearing 黙秘 twice (across the same or repeated calls) moves it into the
    // word box, exactly as the daemon's heard path would.
    send(&app, post("/v2/events/heard", serde_json::json!({ "lang": "ja", "text": "黙秘" }))).await;
    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let box_lemmas: Vec<&str> =
        report["wordBox"].as_array().unwrap().iter().filter_map(|s| s["lemma"].as_str()).collect();
    assert!(box_lemmas.contains(&"黙秘"), "wordBox: {report}");
}

#[tokio::test]
async fn heard_text_requires_auth_and_ignores_unanalyzed_languages() {
    let app = app();
    // No auth → 401.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/events/heard")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"lang":"ja","text":"黙秘"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    // A language with no analyzer records nothing (0 lemmas), not an error.
    let (status, body) =
        send(&app, post("/v2/events/heard", serde_json::json!({ "lang": "xx", "text": "hola" }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lemmas"], 0);
}

#[tokio::test]
async fn info_reports_version_and_build_stamp_without_auth() {
    let app = app();
    let req = Request::builder().uri("/v2/info").body(Body::empty()).unwrap();
    let (status, json) = send(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json["service"], "savi-cloud");
    assert_eq!(json["version"], env!("CARGO_PKG_VERSION"));
    // Build stamps always present (fall back to "unknown", never empty).
    assert!(!json["gitSha"].as_str().unwrap().is_empty());
    assert!(!json["builtAt"].as_str().unwrap().is_empty());
}
