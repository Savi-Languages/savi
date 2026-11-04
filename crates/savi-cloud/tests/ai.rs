//! HTTP tests for the AI proxy (`POST /v2/ai/chat`, `POST /v2/ai/translate`)
//! over the in-memory store + a `FakeLlm` transport (no network): auth, the
//! unconfigured 501, provider fallback, the 502 when all fail, and the
//! DeepL→LLM translation fallback — plus SV-10's bring-your-own-key: a user's
//! own provider credentials are tried BEFORE savi's on every AI path.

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
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

/// An AiState with one Groq chat provider + one DeepL key, wired to a
/// `FakeLlm`.
fn ai_with(fake: FakeLlm) -> Option<Arc<AiState>> {
    Some(AiState::from_parts(
        vec![ChatProvider::new("groq", false, "llama")],
        vec!["k1".into()],
        Arc::new(fake),
    ))
}

/// An app whose deployment has BOTH an `AiState` and a sealing secret, so a
/// user can store their own keys through the real endpoint and then spend them
/// through the real chain. Returns the router and the shared `FakeLlm`, since
/// the assertions are about which credential the transport saw.
fn app_byok(
    fake: Arc<FakeLlm>,
    savi_chat: Vec<ChatProvider>,
    savi_deepl: Vec<String>,
) -> axum::Router {
    use base64::Engine as _;
    let secret = base64::engine::general_purpose::STANDARD.encode([11u8; 32]);
    let state = Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        coverage_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        distribution_cache: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: Some(AiState::from_parts(savi_chat, savi_deepl, fake)),
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: Some(Arc::new(
            savi_cloud::crypto::TokenKey::from_base64_named(
                &secret,
                "SAVI_KEY_SEAL_SECRET",
            )
            .unwrap(),
        )),
        target_locks: Default::default(),
    });
    build_router(state)
}

/// Store one of the user's own keys through the real endpoint.
async fn add_user_key(
    app: &axum::Router,
    provider: &str,
    key: &str,
    model: Option<&str>,
) {
    let mut body = serde_json::json!({ "provider": provider, "key": key });
    if let Some(m) = model {
        body["model"] = serde_json::Value::String(m.into());
    }
    let (status, res) = send(app, post("/v2/api-keys", body)).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "could not store {provider} key: {res}"
    );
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

#[tokio::test]
async fn research_requires_auth_and_a_search_provider() {
    let app = app(ai_with(FakeLlm::new()));
    let body = serde_json::json!({"messages":[{"role":"user","content":"series \
         numbering"}]});
    assert_eq!(
        send(&app, post_noauth("/v2/ai/research", body.clone()))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(&app, post("/v2/ai/research", body)).await.0,
        StatusCode::NOT_IMPLEMENTED
    );
}

struct ResearchOnly;
impl savi_cloud::ai::LlmTransport for ResearchOnly {
    fn research(
        &self,
        provider: &ChatProvider,
        _: &[savi_cloud::ai::ChatMessage],
    ) -> Result<savi_cloud::ai::ResearchResponse, savi_cloud::ai::LlmError>
    {
        assert_eq!(provider.name, "openrouter");
        Ok(savi_cloud::ai::ResearchResponse {
            text: "Numbering evidence".into(),
            truncated: false,
            sources: vec![savi_cloud::ai::ResearchSource {
                url: "https://example.com/guide".into(),
                title: "Guide".into(),
                content: None,
            }],
        })
    }
    fn chat(
        &self,
        _: &ChatProvider,
        _: &[savi_cloud::ai::ChatMessage],
        _: u32,
    ) -> Result<savi_cloud::ai::Completion, savi_cloud::ai::LlmError> {
        panic!("ungrounded fallback must not run")
    }
    fn translate(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: std::time::Duration,
    ) -> Result<savi_cloud::ai::DeeplResult, savi_cloud::ai::LlmError> {
        unreachable!()
    }
}
#[tokio::test]
async fn research_preserves_sources_and_rejects_oversized_input() {
    let app = app(Some(AiState::from_parts(
        vec![
            ChatProvider::new("groq", false, "fast"),
            ChatProvider::new("openrouter", false, "search"),
        ],
        vec![],
        Arc::new(ResearchOnly),
    )));
    let (status, body) = send(
        &app,
        post(
            "/v2/ai/research",
            serde_json::json!({"messages":[{"role":"user",
        "content":"series numbering"}]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["sources"][0]["url"], "https://example.com/guide");
    let (status, _) = send(
        &app,
        post(
            "/v2/ai/research",
            serde_json::json!({"messages":[{"role":"user",
        "content":"x".repeat(60001)}]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

// ── SV-10: the user's own keys come first ────────────────────────────────────

fn chat_body() -> serde_json::Value {
    serde_json::json!({ "messages": [{ "role": "user", "content": "hola" }] })
}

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
