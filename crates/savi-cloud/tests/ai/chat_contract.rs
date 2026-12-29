use super::fixtures::{ai_with, app, post, post_noauth, send};
use super::*;

#[tokio::test]
async fn ai_routes_require_auth() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Ok("hi"))));
    let (status, _) = send(
        &app,
        post_noauth("/v2/ai/chat", serde_json::json!({ "messages": [] })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(
        &app,
        post_noauth(
            "/v2/ai/translate",
            serde_json::json!({ "text": "hi", "targetLang": "es" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn unconfigured_deployment_answers_501() {
    let app = app(None);
    let (status, _) = send(
        &app,
        post(
            "/v2/ai/chat",
            serde_json::json!({ "messages": [{"role":"user","content":"hi"}] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    let (status, _) = send(
        &app,
        post(
            "/v2/ai/translate",
            serde_json::json!({ "text": "hi", "targetLang": "es" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn chat_returns_the_provider_completion() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Ok("an answer"))));
    let (status, body) = send(
        &app,
        post(
            "/v2/ai/chat",
            serde_json::json!({ "messages": [{"role":"user","content":"hi"}] }),
        ),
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
    let (status, _) = send(
        &app,
        post("/v2/ai/chat", serde_json::json!({ "messages": [] })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn chat_all_providers_fail_is_502() {
    let app = app(ai_with(FakeLlm::new().with_chat("groq", Err(500))));
    let (status, _) = send(
        &app,
        post(
            "/v2/ai/chat",
            serde_json::json!({ "messages": [{"role":"user","content":"hi"}] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}
