use super::fixtures::{app, app_byok, chat_body, post, send};
use super::*;

#[tokio::test]
async fn a_dead_chain_reports_which_provider_said_what() {
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("groq", Err(404))
            .with_chat("anthropic", Err(402)),
    );
    let app = app_byok(
        fake,
        vec![
            ChatProvider::new("groq", false, "llama-3.3-70b-versatile"),
            ChatProvider::new("anthropic", true, "claude-x"),
        ],
        vec![],
    );

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    let message = body["error"].as_str().unwrap_or_default();

    // Both providers named, with the model each was asked for — that model id
    // IS the thing that has to be fixed, so it has to be in the message.
    assert!(message.contains("groq"), "{message}");
    assert!(message.contains("llama-3.3-70b-versatile"), "{message}");
    assert!(message.contains("anthropic"), "{message}");
    assert!(message.contains("404"), "{message}");
    assert!(message.contains("402"), "{message}");
}

#[tokio::test]
async fn an_all_404_chain_is_called_a_configuration_fault() {
    // The distinction that matters when reading a 502 at 2am: a model id rotted
    // (fix the config) versus the providers are down (wait). Every provider
    // rejecting the MODEL is never an outage.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("groq", Err(404))
            .with_chat("gemini", Err(404)),
    );
    let app = app_byok(
        fake,
        vec![
            ChatProvider::new("groq", false, "gone"),
            ChatProvider::new("gemini", false, "also-gone"),
        ],
        vec![],
    );

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    let message = body["error"].as_str().unwrap_or_default();
    assert!(message.contains("configuration fault"), "{message}");
    assert!(message.contains("not an outage"), "{message}");
}

#[tokio::test]
async fn a_mixed_failure_is_not_blamed_on_configuration() {
    // A 500 is an outage. Calling that a configuration fault would send the
    // operator to edit a model id that was never wrong.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("groq", Err(404))
            .with_chat("gemini", Err(500)),
    );
    let app = app_byok(
        fake,
        vec![
            ChatProvider::new("groq", false, "gone"),
            ChatProvider::new("gemini", false, "fine"),
        ],
        vec![],
    );

    let (_, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    let message = body["error"].as_str().unwrap_or_default();
    assert!(!message.contains("configuration fault"), "{message}");
    assert!(message.contains("every provider failed"), "{message}");
}

#[tokio::test]
async fn a_404_is_still_never_retried_but_a_500_is() {
    // The original report guessed "lack of fallback retries". The chain does
    // fall through, and a 404 is correctly not retried — retrying a retired
    // model id just doubles the wait before the same answer.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("groq", Err(404))
            .with_chat("gemini", Err(500)),
    );
    let app = app_byok(
        fake.clone(),
        vec![
            ChatProvider::new("groq", false, "gone"),
            ChatProvider::new("gemini", false, "fine"),
        ],
        vec![],
    );
    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(fake.chat_calls(), vec!["groq", "gemini", "gemini"]);
}

#[tokio::test]
async fn one_live_provider_still_serves_a_chain_of_dead_ones() {
    // The shape of the real incident: three stale ids and one working provider.
    // The chain has to walk past the corpses and answer.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("openrouter", Err(408))
            .with_chat("gemini", Err(404))
            .with_chat("groq", Ok("scene brief")),
    );
    let app = app_byok(
        fake.clone(),
        vec![
            ChatProvider::new("openrouter", false, "stalled"),
            ChatProvider::new("gemini", false, "retired"),
            ChatProvider::new("groq", false, "openai/gpt-oss-120b"),
        ],
        vec![],
    );

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["provider"], "groq");
    assert_eq!(body["text"], "scene brief");
}

#[tokio::test]
async fn an_empty_reply_is_reported_rather_than_silently_skipped() {
    let fake = Arc::new(FakeLlm::new().with_chat("groq", Ok("   ")));
    let app =
        app_byok(fake, vec![ChatProvider::new("groq", false, "m")], vec![]);
    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert!(
        body["error"]
            .as_str()
            .unwrap_or_default()
            .contains("empty reply"),
        "{body}"
    );
}

#[tokio::test]
async fn a_failure_says_which_call_died() {
    // "every provider failed" is identical whether the SCENE could not be
    // planned or one character could not answer, and those send you looking in
    // completely different places.
    let fake = Arc::new(FakeLlm::new().with_chat("groq", Err(404)));
    let app =
        app_byok(fake, vec![ChatProvider::new("groq", false, "gone")], vec![]);

    let body = serde_json::json!({
        "messages": [{ "role": "user", "content": "hola" }],
        "label": "orchestrator"
    });
    let (status, res) = send(&app, post("/v2/ai/chat", body)).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert!(
        res["error"]
            .as_str()
            .unwrap_or_default()
            .starts_with("orchestrator: "),
        "{res}"
    );
}

#[tokio::test]
async fn an_absurd_label_cannot_run_away_with_the_error_message() {
    // Client-supplied free text lands in an error string; cap it.
    let fake = Arc::new(FakeLlm::new().with_chat("groq", Err(404)));
    let app =
        app_byok(fake, vec![ChatProvider::new("groq", false, "gone")], vec![]);
    let body = serde_json::json!({
        "messages": [{ "role": "user", "content": "hola" }],
        "label": "x".repeat(5000)
    });
    let (_, res) = send(&app, post("/v2/ai/chat", body)).await;
    let message = res["error"].as_str().unwrap_or_default();
    assert!(
        message.len() < 500,
        "label was not truncated: {} chars",
        message.len()
    );
}

#[tokio::test]
async fn a_call_without_a_label_still_reads_cleanly() {
    let fake = Arc::new(FakeLlm::new().with_chat("groq", Err(404)));
    let app =
        app_byok(fake, vec![ChatProvider::new("groq", false, "gone")], vec![]);
    let (_, res) = send(&app, post("/v2/ai/chat", chat_body())).await;
    let message = res["error"].as_str().unwrap_or_default();
    assert!(message.starts_with("no configured model"), "{message}");
}
