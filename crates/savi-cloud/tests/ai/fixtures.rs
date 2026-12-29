use super::*;

pub(super) fn app(ai: Option<Arc<AiState>>) -> axum::Router {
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
pub(super) fn ai_with(fake: FakeLlm) -> Option<Arc<AiState>> {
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
pub(super) fn app_byok(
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
pub(super) async fn add_user_key(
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

pub(super) async fn send(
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

pub(super) fn post(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

pub(super) fn post_noauth(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

pub(super) fn chat_body() -> serde_json::Value {
    serde_json::json!({ "messages": [{ "role": "user", "content": "hola" }] })
}
