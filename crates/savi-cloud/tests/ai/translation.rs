use super::fixtures::{ai_with, app, post, send};
use super::*;

#[tokio::test]
async fn translate_returns_deepl_result() {
    let app = app(ai_with(
        FakeLlm::new().with_deepl("k1", Ok(("hola", Some("EN")))),
    ));
    let (status, body) = send(
        &app,
        post(
            "/v2/ai/translate",
            serde_json::json!({ "text": "hi", "targetLang": "es" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["text"], "hola");
    assert_eq!(body["provider"], "deepl");
    assert_eq!(body["detectedSourceLang"], "EN");
}

#[tokio::test]
async fn translate_falls_back_to_llm_when_deepl_exhausted() {
    // DeepL quota exhausted (456) → LLM chain answers.
    let fake = FakeLlm::new()
        .with_deepl("k1", Err(456))
        .with_chat("groq", Ok("hola (llm)"));
    let app = app(ai_with(fake));
    let (status, body) = send(
        &app,
        post(
            "/v2/ai/translate",
            serde_json::json!({ "text": "hi", "targetLang": "es" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["text"], "hola (llm)");
    assert_eq!(body["provider"], "llm:groq");
    // No DeepL detection on the LLM path.
    assert!(body["detectedSourceLang"].is_null());
}
