use super::fixtures::{
    inert_hub, post_json, post_json_split, send, test_env, FakeAnalyzer,
    TestEnv, TOKEN,
};
use super::*;

#[tokio::test]
async fn explain_checks_the_utf16_occurrence_before_requesting_ai() {
    let env = test_env();
    for (offset, expected) in [
        (1, StatusCode::BAD_REQUEST),
        (2, StatusCode::OK),
        (3, StatusCode::BAD_REQUEST),
        (5, StatusCode::OK),
        (7, StatusCode::BAD_REQUEST),
    ] {
        let (status, body) = send(
            &env,
            post_json(
                "/v2/explain",
                serde_json::json!({
                    "text": "😀明日も明日",
                    "term": "明日",
                    "reading": "あす",
                    "offsetUtf16": offset,
                }),
            ),
        )
        .await;
        assert_eq!(status, expected, "{offset}: {body}");
        if status == StatusCode::OK {
            assert_eq!(body["unavailable"], "noAccount");
        }
    }
}

/// SV-16 relay: a signed-in caller's request makes the daemon forward the SAME
/// Supabase JWT to the cloud AI proxy (`POST /v2/ai/chat`) and return its
/// completion — the daemon holds no LLM key. The mock cloud is a synchronous
/// responder on its own OS thread (independent of the test runtime), since
/// `call_cloud` uses blocking `ureq`.
#[tokio::test]
async fn explain_relays_the_owner_jwt_to_the_cloud() {
    use crate::auth_jwt::test_keys;

    // Mock cloud: accept one request, record its Authorization header, answer a
    // canned /v2/ai/chat completion.
    let seen_auth: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let seen = seen_auth.clone();
    let cloud_url = crate::test_http::one_shot_json_cloud(move |req| {
        *seen.lock().unwrap() = req.lines().find_map(|l| {
            let l = l.trim();
            l.strip_prefix("authorization: ")
                .or_else(|| l.strip_prefix("Authorization: "))
                .map(str::to_string)
        });
        concat!(
            r#"{"text":"It marks the topic "#,
            r#"here.","provider":"groq","model":"llama"}"#,
        )
        .to_string()
    });

    // Daemon state pointed at the mock cloud, with account trust provisioned so
    // the owner's JWT is accepted (and thus relayable).
    let library = tempfile::tempdir().unwrap();
    let config = ServerConfig {
        db_path: library.path().join("savi.db"),
        library_dir: library.path().to_path_buf(),
        token: TOKEN.into(),
        default_lang: "xx".into(),
        anki_url: "http://127.0.0.1:1".into(),
        cloud_url,
        whisper_model: None,
        ambient_langs: vec!["es".into(), "ja".into()],
    };
    let store = EventStore::open(&config.db_path).unwrap();
    let analyzers = AnalyzerRegistry::new();
    analyzers.preload("xx", Arc::new(FakeAnalyzer));
    let state = Arc::new(AppState {
        outbox: Default::default(),
        store: Mutex::new(store),
        analyzers,
        ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
        config,
        trust: auth_jwt::TrustState::default(),
        audio_engine: crate::capture_audio::AudioEngine::new(),
        tap_factory: Box::new(|_| {
            Box::new(crate::tap::FakeCaptureSource::new(3))
        }),
        tap_hub: inert_hub(),
        browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        fault_sink: Default::default(),
        warn_sink: Default::default(),
        audio_off_warned: Default::default(),
        event_sink: Default::default(),
    });
    state.trust.install(&test_keys::jwks(), "owner-1").unwrap();
    let env = TestEnv {
        state,
        _library: Some(library),
    };

    // /v2/explain with the owner's JWT → daemon relays it, returns the
    // completion.
    let jwt = test_keys::token("owner-1");
    let req = Request::builder()
        .method("POST")
        .uri("/v2/explain")
        .header(header::AUTHORIZATION, format!("Bearer {jwt}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "term": "は", "text": "猫は寝る" }).to_string(),
        ))
        .unwrap();
    let (status, body) = send(&env, req).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["explanation"], "It marks the topic here.");

    // The daemon forwarded the EXACT owner JWT — it holds no key of its own.
    assert_eq!(
        seen_auth.lock().unwrap().as_deref(),
        Some(format!("Bearer {jwt}").as_str())
    );
}

/// The credential-split shape of the relay: the LAN token is the bearer
/// (capability), the owner's JWT rides `X-Savi-Account` (identity) — and it is
/// the HEADER's token the daemon relays to the cloud, exactly as sent.
#[tokio::test]
async fn explain_relays_the_account_header_jwt_to_the_cloud() {
    use crate::auth_jwt::test_keys;

    let seen_auth: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let seen = seen_auth.clone();
    let cloud_url = crate::test_http::one_shot_json_cloud(move |req| {
        *seen.lock().unwrap() = req.lines().find_map(|l| {
            let l = l.trim();
            l.strip_prefix("authorization: ")
                .or_else(|| l.strip_prefix("Authorization: "))
                .map(str::to_string)
        });
        concat!(
            r#"{"text":"It marks the topic "#,
            r#"here.","provider":"groq","model":"llama"}"#,
        )
        .to_string()
    });

    let library = tempfile::tempdir().unwrap();
    let config = ServerConfig {
        db_path: library.path().join("savi.db"),
        library_dir: library.path().to_path_buf(),
        token: TOKEN.into(),
        default_lang: "xx".into(),
        anki_url: "http://127.0.0.1:1".into(),
        cloud_url,
        whisper_model: None,
        ambient_langs: vec!["es".into(), "ja".into()],
    };
    let store = EventStore::open(&config.db_path).unwrap();
    let analyzers = AnalyzerRegistry::new();
    analyzers.preload("xx", Arc::new(FakeAnalyzer));
    let state = Arc::new(AppState {
        outbox: Default::default(),
        store: Mutex::new(store),
        analyzers,
        ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
        config,
        trust: auth_jwt::TrustState::default(),
        audio_engine: crate::capture_audio::AudioEngine::new(),
        tap_factory: Box::new(|_| {
            Box::new(crate::tap::FakeCaptureSource::new(3))
        }),
        tap_hub: inert_hub(),
        browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        fault_sink: Default::default(),
        warn_sink: Default::default(),
        audio_off_warned: Default::default(),
        event_sink: Default::default(),
    });
    state.trust.install(&test_keys::jwks(), "owner-1").unwrap();
    let env = TestEnv {
        state,
        _library: Some(library),
    };

    let jwt = test_keys::token("owner-1");
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            &jwt,
            serde_json::json!({ "term": "は", "text": "猫は寝る" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["explanation"], "It marks the topic here.");
    assert!(body.get("unavailable").is_none(), "body: {body}");

    assert_eq!(
        seen_auth.lock().unwrap().as_deref(),
        Some(format!("Bearer {jwt}").as_str())
    );
}

// ── Ingest (real ffmpeg) ─────────────────────────────────────────────────
