//! HTTP tests for the AI proxy (`POST /v2/ai/chat`, `POST /v2/ai/translate`)
//! over the in-memory store + a `FakeLlm` transport (no network): auth, the
//! unconfigured 501, provider fallback, the 502 when all fail, and the
//! DeepL→LLM translation fallback.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::ai::{AiState, ChatProvider, FakeLlm};
use savi_cloud::auth::Auth;
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};

fn app(ai: Option<Arc<AiState>>) -> axum::Router {
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
    });
    build_router(state)
}

/// An AiState with one Groq chat provider + one DeepL key, wired to a `FakeLlm`.
fn ai_with(fake: FakeLlm) -> Option<Arc<AiState>> {
    Some(AiState::from_parts(
        vec![ChatProvider::new("groq", false, "llama")],
        vec!["k1".into()],
        Arc::new(fake),
    ))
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

fn post_noauth(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn ai_routes_require_auth() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Ok("hi"))));
    let (status, _) =
        send(&app, post_noauth("/v2/ai/chat", serde_json::json!({ "messages": [] }))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(
        &app,
        post_noauth("/v2/ai/translate", serde_json::json!({ "text": "hi", "targetLang": "es" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn unconfigured_deployment_answers_501() {
    let app = app(None);
    let (status, _) = send(
        &app,
        post("/v2/ai/chat", serde_json::json!({ "messages": [{"role":"user","content":"hi"}] })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    let (status, _) =
        send(&app, post("/v2/ai/translate", serde_json::json!({ "text": "hi", "targetLang": "es" }))).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn chat_returns_the_provider_completion() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Ok("an answer"))));
    let (status, body) = send(
        &app,
        post("/v2/ai/chat", serde_json::json!({ "messages": [{"role":"user","content":"hi"}] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["text"], "an answer");
    assert_eq!(body["provider"], "groq");
    assert_eq!(body["model"], "llama");
}

#[tokio::test]
async fn chat_empty_messages_is_400() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Ok("hi"))));
    let (status, _) = send(&app, post("/v2/ai/chat", serde_json::json!({ "messages": [] }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn chat_all_providers_fail_is_502() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Err(500))));
    let (status, _) = send(
        &app,
        post("/v2/ai/chat", serde_json::json!({ "messages": [{"role":"user","content":"hi"}] })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn translate_returns_deepl_result() {
    let app = app(ai_with(FakeLlm::new().with_deepl("k1", Ok(("hola", Some("EN"))))));
    let (status, body) =
        send(&app, post("/v2/ai/translate", serde_json::json!({ "text": "hi", "targetLang": "es" }))).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["text"], "hola");
    assert_eq!(body["provider"], "deepl");
    assert_eq!(body["detectedSourceLang"], "EN");
}

#[tokio::test]
async fn translate_falls_back_to_llm_when_deepl_exhausted() {
    // DeepL quota exhausted (456) → LLM chain answers.
    let fake = FakeLlm::new().with_deepl("k1", Err(456)).with_chat("groq", Ok("hola (llm)"));
    let app = app(ai_with(fake));
    let (status, body) =
        send(&app, post("/v2/ai/translate", serde_json::json!({ "text": "hi", "targetLang": "es" }))).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["text"], "hola (llm)");
    assert_eq!(body["provider"], "llm:groq");
    // No DeepL detection on the LLM path.
    assert!(body["detectedSourceLang"].is_null());
}
