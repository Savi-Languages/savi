use super::fixtures::{add_user_key, app, app_byok, chat_body, post, send};
use super::*;

#[tokio::test]
async fn a_users_own_key_is_spent_before_savis() {
    // Both providers would succeed, so the ONLY thing deciding the outcome is
    // the order — which is the promise under test.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("anthropic", Ok("from anthropic"))
            .with_chat("groq", Ok("from groq")),
    );
    let app = app_byok(
        fake.clone(),
        vec![ChatProvider::new("groq", false, "llama")],
        vec![],
    );
    add_user_key(&app, "anthropic", "sk-ant-users-own", None).await;

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["provider"], "anthropic");
    assert_eq!(
        fake.chat_calls(),
        vec!["anthropic"],
        "savi's chain must not be reached"
    );

    let (_, key, _) = fake.chat_specs()[0].clone();
    assert_eq!(
        key, "sk-ant-users-own",
        "the user's OWN credential must be the one spent"
    );
}

#[tokio::test]
async fn the_most_recently_added_key_is_the_one_spent_first() {
    // Both would answer, so order is the whole assertion. Adding a key is how
    // the user says "use this one" — there is no reorder control in settings,
    // so if the OLDEST won, promoting a provider would mean deleting and
    // re-pasting every other key.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("openai", Ok("from openai"))
            .with_chat("anthropic", Ok("from anthropic")),
    );
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(&app, "openai", "sk-openai-older", None).await;
    add_user_key(&app, "anthropic", "sk-ant-newer", None).await;

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["provider"], "anthropic", "the key added last must win");
    assert_eq!(fake.chat_specs()[0].1, "sk-ant-newer");
}

#[tokio::test]
async fn an_older_key_still_backs_up_the_newest_one() {
    // Newest-first is a preference, not an exclusion: the rest of the user's
    // tier still stands behind it, and savi's chain behind that.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("anthropic", Err(503))
            .with_chat("openai", Ok("from openai")),
    );
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(&app, "openai", "sk-openai-older", None).await;
    add_user_key(&app, "anthropic", "sk-ant-newer", None).await;

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["provider"], "openai",
        "the older key must still be tried"
    );
}

/// Set `ai.model.<provider>` the way the settings UI does.
fn put_setting(provider: &str, model: &str) -> Request<Body> {
    Request::builder()
        .method("PUT")
        .uri("/v2/settings/ai")
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({
                "value": { "model": { provider: model } },
                "updatedAtMs": 1_700_000_000_000i64,
            })
            .to_string(),
        ))
        .unwrap()
}

#[tokio::test]
async fn a_request_may_name_its_own_model_per_provider() {
    // Scene practice runs on its own model without touching the everyday
    // default: the request says which model each provider should use, and
    // it wins over the roaming setting for that call only.
    let fake = Arc::new(FakeLlm::new().with_chat("anthropic", Ok("ok")));
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(&app, "anthropic", "sk-ant-1", None).await;
    send(&app, put_setting("anthropic", "claude-haiku-4-5-20251001")).await;

    let mut body = chat_body();
    body["model"] = serde_json::json!({ "anthropic": "claude-sonnet-5" });
    let (status, _) = send(&app, post("/v2/ai/chat", body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fake.chat_specs()[0].2, "claude-sonnet-5");

    // Without it, the everyday setting serves.
    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(fake.chat_specs()[1].2, "claude-haiku-4-5-20251001");
}

#[tokio::test]
async fn the_roaming_setting_picks_the_model_without_touching_the_key() {
    // The model is a CHOICE; the key is a CREDENTIAL. Storing them on the same
    // row meant changing your mind about a model required pasting the
    // credential again, because a key row has no update path and deliberately
    // never reads a key back.
    let fake = Arc::new(FakeLlm::new().with_chat("anthropic", Ok("ok")));
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(&app, "anthropic", "sk-ant-1", None).await;

    let (status, body) =
        send(&app, put_setting("anthropic", "claude-opus-5")).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(fake.chat_specs()[0].2, "claude-opus-5");
}

#[tokio::test]
async fn the_setting_wins_over_the_model_stored_on_the_key() {
    let fake = Arc::new(FakeLlm::new().with_chat("anthropic", Ok("ok")));
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(
        &app,
        "anthropic",
        "sk-ant-1",
        Some("claude-haiku-4-5-20251001"),
    )
    .await;
    send(&app, put_setting("anthropic", "claude-opus-5")).await;

    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(
        fake.chat_specs()[0].2,
        "claude-opus-5",
        "the roaming choice is the newer statement"
    );
}

#[tokio::test]
async fn a_key_stored_with_a_model_still_uses_it_when_no_setting_exists() {
    // Keys stored before the setting existed keep working, unchanged.
    let fake = Arc::new(FakeLlm::new().with_chat("anthropic", Ok("ok")));
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(&app, "anthropic", "sk-ant-1", Some("claude-opus-5")).await;

    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(fake.chat_specs()[0].2, "claude-opus-5");
}

#[tokio::test]
async fn without_a_user_key_the_chain_is_exactly_what_it_was() {
    let fake = Arc::new(FakeLlm::new().with_chat("groq", Ok("from groq")));
    let app = app_byok(
        fake.clone(),
        vec![ChatProvider::new("groq", false, "llama")],
        vec![],
    );

    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(fake.chat_calls(), vec!["groq"]);
}

#[tokio::test]
async fn a_user_key_serves_a_deployment_that_configured_none() {
    // The self-hoster case: savi has no provider keys at all, so before SV-10
    // this was a 502. The user's own key is now sufficient.
    let fake = Arc::new(FakeLlm::new().with_chat("openai", Ok("from openai")));
    let app = app_byok(fake.clone(), vec![], vec![]);

    let (status, _) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(
        status,
        StatusCode::BAD_GATEWAY,
        "no keys anywhere is still a 502"
    );

    add_user_key(&app, "openai", "sk-openai-mine", None).await;
    let (status, body) = send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["provider"], "openai");
}

#[tokio::test]
async fn the_users_model_choice_is_honoured_and_defaults_when_omitted() {
    let fake = Arc::new(FakeLlm::new().with_chat("anthropic", Ok("ok")));
    let app = app_byok(fake.clone(), vec![], vec![]);
    add_user_key(&app, "anthropic", "sk-ant-1", Some("claude-opus-5")).await;

    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(fake.chat_specs()[0].2, "claude-opus-5");

    // A second key with no model falls back to savi's default for the provider.
    let fake2 = Arc::new(FakeLlm::new().with_chat("anthropic", Ok("ok")));
    let app2 = app_byok(fake2.clone(), vec![], vec![]);
    add_user_key(&app2, "anthropic", "sk-ant-2", None).await;
    send(&app2, post("/v2/ai/chat", chat_body())).await;
    assert!(
        fake2.chat_specs()[0].2.starts_with("claude-"),
        "got {}",
        fake2.chat_specs()[0].2
    );
}

#[tokio::test]
async fn user_keys_are_ordered_before_savis_even_on_the_fast_profile() {
    // `fast` pulls Groq forward WITHIN a tier, never across one: spending
    // savi's key because it is quicker would break the promise.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("anthropic", Ok("mine"))
            .with_chat("groq", Ok("savi's")),
    );
    let app = app_byok(
        fake.clone(),
        vec![ChatProvider::new("groq", false, "llama")],
        vec![],
    );
    add_user_key(&app, "anthropic", "sk-ant-1", None).await;

    let body = serde_json::json!({
        "messages": [{ "role": "user", "content": "hola" }],
        "profile": "fast"
    });
    let (status, res) = send(&app, post("/v2/ai/chat", body)).await;
    assert_eq!(status, StatusCode::OK, "{res}");
    assert_eq!(fake.chat_calls(), vec!["anthropic"]);
}

#[tokio::test]
async fn a_users_deepl_key_is_tried_before_savis() {
    let fake = Arc::new(
        FakeLlm::new()
            .with_deepl("user-deepl", Ok(("mine", None)))
            .with_deepl("savi-deepl", Ok(("savi's", None))),
    );
    let app = app_byok(fake.clone(), vec![], vec!["savi-deepl".into()]);
    add_user_key(&app, "deepl", "user-deepl", None).await;

    let body = serde_json::json!({ "text": "hola", "targetLang": "en" });
    let (status, res) = send(&app, post("/v2/ai/translate", body)).await;
    assert_eq!(status, StatusCode::OK, "{res}");
    assert_eq!(res["text"], "mine");
    assert_eq!(fake.deepl_calls(), vec!["user-deepl"]);
}

#[tokio::test]
async fn a_user_key_reaches_the_translate_llm_fallback() {
    // Every DeepL key fails, so translation falls through to the chat chain —
    // the path the founder called out explicitly.
    let fake = Arc::new(
        FakeLlm::new()
            .with_deepl("savi-deepl", Err(456))
            .with_chat("anthropic", Ok("translated by mine")),
    );
    let app = app_byok(fake.clone(), vec![], vec!["savi-deepl".into()]);
    add_user_key(&app, "anthropic", "sk-ant-1", None).await;

    let body = serde_json::json!({ "text": "hola", "targetLang": "en" });
    let (status, res) = send(&app, post("/v2/ai/translate", body)).await;
    assert_eq!(status, StatusCode::OK, "{res}");
    assert_eq!(res["provider"], "llm:anthropic");
    assert_eq!(fake.chat_specs()[0].1, "sk-ant-1");
}

#[tokio::test]
async fn deleting_a_key_stops_it_being_spent_immediately() {
    // The cache has a 60s TTL; a revoked key must not survive it.
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("anthropic", Ok("mine"))
            .with_chat("groq", Ok("savi's")),
    );
    let app = app_byok(
        fake.clone(),
        vec![ChatProvider::new("groq", false, "llama")],
        vec![],
    );

    let (_, created) = send(
        &app,
        post(
            "/v2/api-keys",
            serde_json::json!({ "provider": "anthropic", "key": "sk-ant-1" }),
        ),
    )
    .await;
    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(fake.chat_calls(), vec!["anthropic"]);

    let id = created["id"].as_str().unwrap();
    let req = Request::builder()
        .method("DELETE")
        .uri(format!("/v2/api-keys/{id}"))
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app, req).await;
    assert_eq!(status, StatusCode::OK);

    send(&app, post("/v2/ai/chat", chat_body())).await;
    assert_eq!(
        fake.chat_calls(),
        vec!["anthropic", "groq"],
        "the deleted key must not be reused"
    );
}

#[tokio::test]
async fn one_users_key_is_never_spent_for_another() {
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("anthropic", Ok("mine"))
            .with_chat("groq", Ok("savi's")),
    );
    let app = app_byok(
        fake.clone(),
        vec![ChatProvider::new("groq", false, "llama")],
        vec![],
    );
    add_user_key(&app, "anthropic", "sk-ant-leons", None).await;

    let req = Request::builder()
        .method("POST")
        .uri("/v2/ai/chat")
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(chat_body().to_string()))
        .unwrap();
    let (status, body) = send(&app, req).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        fake.chat_calls(),
        vec!["groq"],
        "khalifa must fall to savi's chain, not leon's key"
    );
}

// ── Diagnosing a dead chain (2026-08-30) ─────────────────────────────────────
//
// Every default model id had rotted at once. The chain behaved correctly — it
// tried all four providers, and 404s are deliberately not retried because they
// never recover — but the client got a bare "all AI providers failed" and the
// only evidence was four warnings in a terminal. The fix is not more retries;
// it is saying what happened.
