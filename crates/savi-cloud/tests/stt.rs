//! `POST /v2/ai/transcribe` over the in-memory store + a `FakeStt` transport
//! (SV-10): the unconfigured 501, auth, size limits, provider fallback, and
//! the promises the privacy scoping obliges this endpoint to keep.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::store::InMemoryStore;
use savi_cloud::stt::{FakeStt, SttProvider, SttState};
use savi_cloud::{build_router, AppState};

fn app(stt: Option<Arc<SttState>>) -> axum::Router {
    let store = Arc::new(InMemoryStore::default());
    with_consent(&store, &["leon"]);
    app_on(stt, store)
}

/// Record the scene-practice disclosure as accepted for these users. The
/// in-memory store's futures complete on their first poll, so a sync helper
/// can drive them without a runtime of its own.
fn with_consent(store: &InMemoryStore, users: &[&str]) {
    use savi_cloud::store::Store;
    use std::future::Future;
    use std::task::{Context, Poll, Waker};
    for user in users {
        let fut = store.put_setting(
            user,
            "chatConsent",
            serde_json::json!({
                "acceptedAtMs": 1,
                "version": savi_cloud::chat::CHAT_CONSENT_VERSION
            }),
            1,
        );
        let mut fut = std::pin::pin!(fut);
        match fut.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Ready(r) => {
                r.expect("seed consent");
            }
            Poll::Pending => panic!("the in-memory store never waits"),
        }
    }
}

fn app_on(
    stt: Option<Arc<SttState>>,
    store: Arc<InMemoryStore>,
) -> axum::Router {
    let state = Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        coverage_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        distribution_cache: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt,
        seal_key: None,
        target_locks: Default::default(),
    });
    build_router(state)
}

fn configured(fake: Arc<FakeStt>) -> Option<Arc<SttState>> {
    Some(SttState::from_parts(
        vec![
            SttProvider::new("groq", "whisper-large-v3-turbo"),
            SttProvider::new("openai", "gpt-4o-mini-transcribe"),
        ],
        fake,
    ))
}

fn post(uri: &str, bytes: Vec<u8>) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .header(header::CONTENT_TYPE, "audio/webm;codecs=opus")
        .body(Body::from(bytes))
        .unwrap()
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

#[tokio::test]
async fn unconfigured_deployment_answers_501() {
    let (status, _) =
        send(&app(None), post("/v2/ai/transcribe", b"audio".to_vec())).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn transcription_requires_auth() {
    let fake = Arc::new(FakeStt::new().with("groq", Ok("hola")));
    let res = app(configured(fake))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/ai/transcribe")
                .body(Body::from("audio"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn returns_the_transcript_and_who_produced_it() {
    let fake = Arc::new(
        FakeStt::new().with("groq", Ok("  Quiero facturar esta maleta.  ")),
    );
    let (status, body) = send(
        &app(configured(fake)),
        post("/v2/ai/transcribe", b"audio".to_vec()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["text"], "Quiero facturar esta maleta.");
    assert_eq!(body["provider"], "groq");
}

#[tokio::test]
async fn an_empty_body_is_400_not_a_provider_call() {
    let fake = Arc::new(FakeStt::new().with("groq", Ok("hola")));
    let (status, _) = send(
        &app(configured(fake.clone())),
        post("/v2/ai/transcribe", Vec::new()),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        fake.calls().is_empty(),
        "nothing should have been sent upstream"
    );
}

#[tokio::test]
async fn an_oversized_clip_is_413_before_it_reaches_a_provider() {
    let fake = Arc::new(FakeStt::new().with("groq", Ok("hola")));
    // Both just over the line and well over it. The route's limit rejects
    // these inside the body extractor, where axum's own answer was a
    // plain-text 413 — the status was right and the documented fault was not.
    for size in [savi_cloud::stt::MAX_AUDIO_BYTES + 1, 11 * 1024 * 1024] {
        let (status, body) = send(
            &app(configured(fake.clone())),
            post("/v2/ai/transcribe", vec![0u8; size]),
        )
        .await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{size}");
        assert_eq!(body["component"], "cloud.stt", "{size}: {body}");
        assert_eq!(body["code"], "too_large", "{size}: {body}");
    }
    assert!(fake.calls().is_empty());
}

#[tokio::test]
async fn a_clip_over_axums_default_limit_still_gets_through() {
    // The route had no body limit of its own, so axum's 2 MB default answered
    // first: the documented 10 MB was unreachable, and the 413 was plain text
    // with no code.
    let fake = Arc::new(FakeStt::new().with("groq", Ok("hola")));
    let three_mb = vec![1u8; 3 * 1024 * 1024];
    let (status, body) = send(
        &app(configured(fake.clone())),
        post("/v2/ai/transcribe", three_mb),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["text"], "hola");
}

#[tokio::test]
async fn every_provider_failing_says_why() {
    // "all speech providers failed" restated the symptom. The code is the
    // cause, classified the way the chat chain classifies it.
    let fake = Arc::new(
        FakeStt::new()
            .with("groq", Err(401))
            .with("openai", Err(401)),
    );
    let (status, body) = send(
        &app(configured(fake.clone())),
        post("/v2/ai/transcribe", vec![1u8; 2000]),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["code"], "ai_service_unavailable", "{body}");
}

#[tokio::test]
async fn falls_through_to_the_next_provider() {
    let fake = Arc::new(
        FakeStt::new()
            .with("groq", Err(503))
            .with("openai", Ok("hola")),
    );
    let (status, body) = send(
        &app(configured(fake.clone())),
        post("/v2/ai/transcribe", b"a".to_vec()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["provider"], "openai");
    assert_eq!(
        fake.calls(),
        vec!["groq", "groq", "openai"],
        "503 earns one retry"
    );
}

#[tokio::test]
async fn every_provider_failing_is_502() {
    let fake = Arc::new(
        FakeStt::new()
            .with("groq", Err(403))
            .with("openai", Err(403)),
    );
    let (status, _) = send(
        &app(configured(fake)),
        post("/v2/ai/transcribe", b"a".to_vec()),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn passes_the_spoken_language_as_a_base_subtag() {
    let fake = Arc::new(FakeStt::new().with("groq", Ok("hola")));
    send(
        &app(configured(fake.clone())),
        post("/v2/ai/transcribe?lang=es-AR", b"a".to_vec()),
    )
    .await;
    // The handler forwards what it was given; the transport trims it to
    // ISO-639-1.
    assert_eq!(fake.langs(), vec![Some("es-AR".to_string())]);
}

#[tokio::test]
async fn silence_transcribes_to_nothing_rather_than_failing() {
    // A clip with no speech in it is a real outcome. 502-ing would be a lie,
    // and the composer should simply stay empty.
    let fake = Arc::new(FakeStt::new().with("groq", Ok("")));
    let (status, body) = send(
        &app(configured(fake)),
        post("/v2/ai/transcribe", b"a".to_vec()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["text"], "");
}

/// The privacy scoping, enforced structurally rather than by memory.
///
/// CLAUDE.md constraint #1 is relaxed for deliberate push-to-talk on the
/// explicit condition that nothing is retained. The cheapest durable way to
/// keep that promise is to make it impossible to break without noticing: if
/// `stt.rs` cannot reach a store or a filesystem, it cannot persist anything,
/// and adding the import is what this test objects to.
#[test]
fn the_stt_module_cannot_persist_audio() {
    // Comments are skipped: the module doc explains the rule, and a check that
    // trips on its own documentation teaches people to delete the
    // documentation.
    let code: String = include_str!("../src/stt.rs")
        .lines()
        .filter(|l| {
            let t = l.trim_start();
            !(t.starts_with("//") || t.starts_with("*") || t.starts_with("/*"))
        })
        .collect::<Vec<_>>()
        .join("\n");

    for forbidden in
        // `AppState` and `State<` too: the handler that holds the state lives
        // in `stt_route.rs`, so this module cannot reach `.store` or
        // `.objects` even by accident.
        [
            "use crate::store",
            "std::fs",
            "File::create",
            "tokio::fs",
            "AppState",
            "State<",
            ".objects",
        ]
    {
        assert!(
            !code.contains(forbidden),
            "stt.rs references `{forbidden}` — audio must never be written \
                 anywhere"
        );
    }
}

/// Logs carry codes and numbers, never the user's words.
#[test]
fn the_stt_module_never_logs_a_transcript() {
    let src = include_str!("../src/stt.rs");
    for line in src.lines() {
        let l = line.trim();
        if !(l.starts_with("savi_notice!")
            || l.starts_with("savi_warn!")
            || l.starts_with("savi_info!"))
        {
            continue;
        }
        for leak in ["text", "transcript", "t.text", ".text}"] {
            assert!(
                !l.contains(leak),
                "log line may leak the user's speech: {l}"
            );
        }
    }
}

#[tokio::test]
async fn no_audio_leaves_before_the_disclosure_is_accepted() {
    let fake = Arc::new(FakeStt::new().with("groq", Ok("hola")));
    let app =
        app_on(configured(fake.clone()), Arc::new(InMemoryStore::default()));
    let (status, body) =
        send(&app, post("/v2/ai/transcribe", vec![1u8; 2000])).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["code"], "consent_required");
    assert!(fake.calls().is_empty(), "nothing was sent to a provider");
}
