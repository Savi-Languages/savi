//! Route tests over `tower::oneshot` — no sockets, no TLS (TLS binding is
//! the shell's concern). A fake whitespace analyzer registered as "xx"
//! keeps the default loop independent of the embedded JA dictionary; the
//! production JaAnalyzer path is covered by savi-core's ja-gated tests.

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use crate::store::EventStore;
use savi_core::analyzer::{AnalyzedToken, Analyzer};
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::vocab::{Bucket, EventLog};

use super::*;

const TOKEN: &str = "test-token";

struct FakeAnalyzer;

impl Analyzer for FakeAnalyzer {
    fn lang(&self) -> &'static str {
        "xx"
    }

    fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
        text.split_whitespace()
            .map(|w| AnalyzedToken {
                surface: w.into(),
                lemma: w.into(),
                pos: if w.starts_with("noise_") {
                    "記号".into()
                } else {
                    "名詞".into()
                },
                pos_sub: "一般".into(),
                reading: Some(format!("yomi-{w}")),
            })
            .collect()
    }
}

struct TestEnv {
    state: Arc<AppState>,
    // `None` for capture-route envs, whose library lives under a leaked,
    // process-stable base (see `capture_test_env`) so the global
    // `CaptureManager` OnceLock root is never yanked by a TempDir drop.
    _library: Option<tempfile::TempDir>,
}

fn make_state(library_dir: PathBuf) -> Arc<AppState> {
    make_state_with_factory(
        library_dir,
        Box::new(|_| Box::new(crate::tap::FakeCaptureSource::new(3))),
    )
}

/// An inert hub for tests: enumerates nothing, spawns nothing.
fn inert_hub() -> Arc<crate::tap::hub::TapHub> {
    crate::tap::hub::TapHub::new(
        Box::new(|_| {
            Err(crate::tap::CaptureError::Unavailable("test hub".into()))
        }),
        Box::new(Vec::new),
    )
}

fn make_state_with_factory(
    library_dir: PathBuf,
    tap_factory: TapFactory,
) -> Arc<AppState> {
    let config = ServerConfig {
        db_path: library_dir.join("savi.db"),
        library_dir,
        token: TOKEN.into(),
        default_lang: "xx".into(),
        // nothing listens — upstream errors only
        anki_url: "http://127.0.0.1:1".into(),
        // no cloud in unit tests → AI features are off
        cloud_url: String::new(),
        whisper_model: None, // ambient pipeline off in unit tests
        ambient_langs: vec!["es".into(), "ja".into()],
    };
    let store = EventStore::open(&config.db_path).unwrap();
    let analyzers = AnalyzerRegistry::new();
    analyzers.preload("xx", Arc::new(FakeAnalyzer));
    Arc::new(AppState {
        outbox: Default::default(),
        store: Mutex::new(store),
        analyzers,
        ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
        config,
        trust: auth_jwt::TrustState::default(),
        audio_engine: crate::capture_audio::AudioEngine::new(),
        tap_factory,
        tap_hub: inert_hub(),
        browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        fault_sink: Default::default(),
        warn_sink: Default::default(),
        audio_off_warned: Default::default(),
        event_sink: Default::default(),
    })
}

/// A library dir for one test env, under a single leaked base that lives as
/// long as the process.
///
/// EVERY env uses this — not just the capture-specific ones. `CaptureManager`
/// is a process-wide `OnceLock` keyed off the FIRST caller's library root, and
/// the first caller is whichever test wins the race, not whichever test looks
/// like it cares. Any route touching captures or the library (`/v2/episodes`,
/// `/v2/ingest`, `/v2/episode/transcript`, …) calls `global()`, and 33 tests
/// that never mention capture reach one of those. If such a test held a
/// per-test `TempDir`, it could pin the manager root inside a directory that
/// its own teardown then deletes — pulling the working dirs out from under
/// every capture still in flight, which surfaces as spurious 500s and
/// "unable to open database file" far away from the cause.
///
/// The cost is that test dirs are not cleaned up. They are small, they are in
/// the system temp dir, and the alternative is a race that only reproduces
/// under the parallel suite.
fn stable_library_dir(prefix: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static BASE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    static SEQ: AtomicU64 = AtomicU64::new(0);
    // `keep()` leaks the TempDir (no auto-cleanup) so the dir backing the
    // global CaptureManager root survives the whole process.
    let base = BASE.get_or_init(|| tempfile::tempdir().unwrap().keep());
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let library = base.join(format!("{prefix}-{n}"));
    std::fs::create_dir_all(&library).unwrap();
    library
}

fn test_env() -> TestEnv {
    TestEnv {
        state: make_state(stable_library_dir("env")),
        _library: None,
    }
}

/// Env for tests that drive `CaptureManager::global()` directly. Identical to
/// [`test_env`] apart from the tap factory — the root-stability question is
/// settled for both by [`stable_library_dir`].
fn capture_test_env() -> TestEnv {
    capture_test_env_with_factory(Box::new(|_| {
        Box::new(crate::tap::FakeCaptureSource::new(3))
    }))
}

fn capture_test_env_with_factory(tap_factory: TapFactory) -> TestEnv {
    TestEnv {
        state: make_state_with_factory(
            stable_library_dir("cap-env"),
            tap_factory,
        ),
        _library: None,
    }
}

fn write_sidecar(
    env: &TestEnv,
    id: &str,
    lang: Option<&str>,
    lines: &[(usize, &str, i64, i64)],
) {
    let lines_json: Vec<serde_json::Value> = lines
        .iter()
        .map(|(index, text, start, end)| {
            serde_json::json!({
                "index": index, "text": text,
                "startMs": start, "endMs": end, "sourceStartMs": start
            })
        })
        .collect();
    let sidecar = serde_json::json!({
        "title": id, "source": null, "lang": lang,
        "spans": [], "lines": lines_json
    });
    let path = env.state.sidecar_path(id);
    // Subfolder ids (`Show/Ep`) need their show dir created first.
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, serde_json::to_string_pretty(&sidecar).unwrap())
        .unwrap();
}

async fn send(
    env: &TestEnv,
    req: Request<Body>,
) -> (StatusCode, serde_json::Value) {
    let res = build_router(env.state.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, value)
}

fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap()
}

fn post_json(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

// ── Ambient language scope ───────────────────────────────────────────────

#[tokio::test]
async fn ambient_langs_can_be_narrowed_to_the_studied_language() {
    // The daemon holds no cloud credential, so it cannot read `targetLanguage`
    // itself; the webview pushes it here. Config seeds a permissive default,
    // and this call narrows it.
    let env = test_env();
    assert!(env.state.ambient_lang_allowed("es"), "seeded from config");
    assert!(env.state.ambient_lang_allowed("ja"));

    let (status, body) = send(
        &env,
        post_json(
            "/v2/config/ambient-langs",
            serde_json::json!({ "langs": ["fr"] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["langs"], serde_json::json!(["fr"]));

    assert!(env.state.ambient_lang_allowed("fr"));
    assert!(
        !env.state.ambient_lang_allowed("es"),
        "narrowing must actually drop the rest"
    );
    assert!(!env.state.ambient_lang_allowed("ja"));
}

#[tokio::test]
async fn ambient_langs_are_normalized_to_base_subtags() {
    // `fr-CA` and `FR` both mean French. The ambient pipeline compares against
    // `normalize_lang(detected)`, so anything stored uncanonicalized would
    // never match and would silently disable capture for that language.
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/config/ambient-langs",
            serde_json::json!({ "langs": ["fr-CA", "  DE  ", "fr", ""] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["langs"],
        serde_json::json!(["fr", "de"]),
        "deduped, lowercased, trimmed"
    );
    assert!(env.state.ambient_lang_allowed("fr"));
    assert!(env.state.ambient_lang_allowed("de"));
}

#[tokio::test]
async fn an_empty_ambient_lang_list_is_rejected_and_keeps_the_previous_scope() {
    // "record nothing" is ambient capture turned off, not a language scope.
    // Applying it from a client bug would look exactly like the tap breaking,
    // so it 400s and the previous value survives — the same contract
    // `POST /v2/auth/trust` keeps for a malformed JWKS.
    let env = test_env();
    send(
        &env,
        post_json(
            "/v2/config/ambient-langs",
            serde_json::json!({ "langs": ["ja"] }),
        ),
    )
    .await;

    for bad in [serde_json::json!([]), serde_json::json!(["", "   "])] {
        let (status, _) = send(
            &env,
            post_json(
                "/v2/config/ambient-langs",
                serde_json::json!({ "langs": bad }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}");
        assert!(
            env.state.ambient_lang_allowed("ja"),
            "previous scope must survive: {bad:?}"
        );
    }
}

#[tokio::test]
async fn ambient_langs_requires_auth() {
    let env = test_env();
    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/config/ambient-langs")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "langs": ["fr"] }).to_string(),
        ))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ── Auth ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn auth_rejects_missing_and_wrong_tokens() {
    let env = test_env();

    let bare = Request::builder()
        .uri("/v2/health")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, bare).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let wrong = Request::builder()
        .uri("/v2/health")
        .header(header::AUTHORIZATION, "Bearer nope")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, wrong).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

/// GET with a JWT bearer instead of the LAN token (the extension's port
/// discovery probes `/v2/health` this way once signed in).
fn get_jwt(uri: &str, jwt: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {jwt}"))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn auth_trust_provisions_owner_jwt_auth() {
    let env = test_env();
    let owner_jwt = auth_jwt::test_keys::token("owner-sub");

    // Before provisioning: only the LAN token works.
    let (status, _) = send(&env, get_jwt("/v2/health", &owner_jwt)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Provision trust — authenticated by the LAN token (post_json carries it).
    let (status, body) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "owner-sub" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["keys"], 1);

    // The owner's JWT now authenticates — /v2/health included (port discovery).
    let (status, body) = send(&env, get_jwt("/v2/health", &owner_jwt)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ok"], true);
    let (status, _) = send(&env, get_jwt("/v2/episodes", &owner_jwt)).await;
    assert_eq!(status, StatusCode::OK);

    // ...but a different account's (validly signed) JWT does not.
    let other = auth_jwt::test_keys::token("someone-else");
    let (status, _) = send(&env, get_jwt("/v2/health", &other)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // And the LAN token keeps working (transition path + provisioning secret).
    let (status, _) = send(&env, get("/v2/health")).await;
    assert_eq!(status, StatusCode::OK);
}

/// A GET carrying the LAN token as the bearer plus an account JWT in
/// `X-Savi-Account` — the credential split's normal request shape.
fn get_split(uri: &str, account_jwt: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header("x-savi-account", account_jwt)
        .body(Body::empty())
        .unwrap()
}

/// POST variant of [`get_split`].
fn post_json_split(
    uri: &str,
    account_jwt: &str,
    body: serde_json::Value,
) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header("x-savi-account", account_jwt)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// Provision account trust over the LAN token, as the desktop webview does.
async fn provision_owner(env: &TestEnv, owner_sub: &str) {
    let (status, _) = send(
        env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": owner_sub }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

/// The credential split's core guarantee: a wrong-account identity degrades AI
/// to a TYPED reason and costs nothing else. Under the old single-bearer
/// scheme this exact request shape (one string serving as both capability and
/// identity) was a total 401 — tokenizer, dictionary, capture all dead over a
/// credential only AI needs.
#[tokio::test]
async fn wrong_account_header_degrades_ai_only() {
    let env = test_env();
    provision_owner(&env, "owner-sub").await;
    let other = auth_jwt::test_keys::token("someone-else");

    // Local endpoints: untouched by the mismatched identity.
    let (status, body) = send(&env, get_split("/v2/health", &other)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let (status, _) = send(&env, get_split("/v2/episodes", &other)).await;
    assert_eq!(status, StatusCode::OK);

    // AI: off, and it says WHY — the account is real, just not this machine's.
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            &other,
            serde_json::json!({ "term": "は", "text": "猫は寝る" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["explanation"], serde_json::Value::Null);
    assert_eq!(body["unavailable"], "accountMismatch");

    // Same contract on /v2/segment: rule-based tokens still come back.
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/segment",
            &other,
            serde_json::json!({ "lang": "xx", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ai"], false);
    assert_eq!(body["unavailable"], "accountMismatch");
    assert!(!body["tokens"].as_array().unwrap().is_empty());
}

/// An identity the daemon can't verify — expired token, or (here) trust never
/// provisioned because the desktop app hasn't signed in — is NOT a mismatch:
/// "sign into the same account" would be wrong advice, so it gets its own name.
#[tokio::test]
async fn unverifiable_header_reads_as_unverified_not_mismatch() {
    let env = test_env();

    // No trust provisioned: even the true owner's token can't verify yet.
    let owner = auth_jwt::test_keys::token("owner-sub");
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            &owner,
            serde_json::json!({ "term": "x", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["unavailable"], "accountUnverified");

    // Provisioned, but the header is garbage — still unverified, not mismatch.
    provision_owner(&env, "owner-sub").await;
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            "not-a-jwt",
            serde_json::json!({ "term": "x", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["unavailable"], "accountUnverified");
}

/// A LAN-token caller sending no identity at all: AI is off with `noAccount` —
/// the daemon reports the absence it can see, nothing more.
#[tokio::test]
async fn lan_only_caller_reads_no_account() {
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/explain",
            serde_json::json!({ "term": "x", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["explanation"], serde_json::Value::Null);
    assert_eq!(body["unavailable"], "noAccount");
}

/// `X-Savi-Account` is identity, never capability: without a valid
/// Authorization it opens nothing, owner's token or not.
#[tokio::test]
async fn account_header_grants_no_access() {
    let env = test_env();
    provision_owner(&env, "owner-sub").await;
    let owner = auth_jwt::test_keys::token("owner-sub");

    let headerless_auth = Request::builder()
        .uri("/v2/health")
        .header("x-savi-account", &owner)
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, headerless_auth).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let wrong_bearer = Request::builder()
        .uri("/v2/health")
        .header(header::AUTHORIZATION, "Bearer nope")
        .header("x-savi-account", &owner)
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, wrong_bearer).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn auth_trust_requires_a_credential_and_valid_body() {
    let env = test_env();

    // No credential → the middleware rejects the trust call itself.
    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/auth/trust")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "x" })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Authed but useless payloads → 400, and JWT auth stays fail-closed.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": { "keys": [] }, "ownerSub": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &env,
        get_jwt("/v2/health", &auth_jwt::test_keys::token("x")),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn auth_rejects_jwt_in_the_query_string() {
    // `?token=` is the <audio> fallback and stays LAN-token-only: a JWT in a
    // URL would leak into logs/history, so it must NOT authenticate there.
    let env = test_env();
    let jwt = auth_jwt::test_keys::token("owner-sub");
    let (status, _) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "owner-sub" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let via_query = Request::builder()
        .uri(format!("/v2/health?token={jwt}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, via_query).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ── Episode transcript (hover-only gist source) ──────────────────────────

#[tokio::test]
async fn episode_transcript_is_stored_and_read_back() {
    let env = test_env();
    let srt =
        "1\n00:00:00,500 --> 00:00:02,000\nこんにちは\n\n2\n00:00:03,000 --> \
         00:00:04,000\n元気ですか\n";
    let (status, body) = send(
        &env,
        post_json(
            "/v2/episode/transcript",
            serde_json::json!({ "episodeId": "netflix:12345",
                 "content": srt,
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ok"], true);

    // Written where episode_transcript() reads from (captureId =
    // safe(episodeId)).
    let path = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join("netflix_12345")
        .join("subtitles.srt");
    assert_eq!(std::fs::read_to_string(path).unwrap(), srt);

    // ...and the mine path's transcript reader picks it up.
    let lines =
        episode_transcript(&env.state.config.library_dir, "netflix:12345")
            .unwrap();
    assert_eq!(
        lines,
        vec!["こんにちは".to_string(), "元気ですか".to_string()]
    );
}

#[tokio::test]
async fn episode_transcript_rejects_empty_and_sanitizes_format() {
    let env = test_env();
    // Blank content → 400.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episode/transcript",
            serde_json::json!({ "episodeId": "x", "content": "  " }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // A hostile `format` can't escape the episode dir — it's coerced to srt.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episode/transcript",
            serde_json::json!({
                "episodeId": "y",
                "content": "1\n00:00:00,000 --> 00:00:01,000\nhi\n",
                "format": "../../evil"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(env
        .state
        .config
        .library_dir
        .join(".episodes/y/subtitles.srt")
        .exists());
}

#[tokio::test]
async fn auth_accepts_header_and_query_token() {
    let env = test_env();

    let (status, body) = send(&env, get("/v2/health")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let query = Request::builder()
        .uri(format!("/v2/health?token={TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, query).await;
    assert_eq!(status, StatusCode::OK);
}

// ── Id validation ────────────────────────────────────────────────────────

#[test]
fn valid_id_accepts_flat_and_one_level_rejects_traversal() {
    // Accept: flat legacy ids and one-level `Show/Ep` subpaths.
    for ok in [
        "ep1",
        "Show/Ep",
        "ep-test",
        "ep_1",
        "My Show/Chapter 1",
        "呪術廻戦/第1話",
    ] {
        assert!(valid_id(ok), "expected valid: {ok:?}");
    }
    // Reject: traversal, absolute/trailing slashes, too-deep, dotfiles,
    // empties.
    for bad in [
        "",
        ".",
        "..",
        "../x",
        "a/..",
        "a/b/c",
        "/x",
        "x/",
        ".hidden",
        "Show/.hidden",
        "a\\b",
        "..\\x",
        "a/b/",
        "/",
        "//",
    ] {
        assert!(!valid_id(bad), "expected invalid: {bad:?}");
    }
}

#[test]
fn normalize_lang_collapses_track_variants_to_base() {
    assert_eq!(normalize_lang("ja"), "ja");
    assert_eq!(normalize_lang("ja-CC"), "ja");
    assert_eq!(normalize_lang("JA-CC"), "ja");
    assert_eq!(normalize_lang("es-419"), "es");
    assert_eq!(normalize_lang("xx_YY"), "xx");
    assert_eq!(normalize_lang(""), "");
}

// ── Episodes ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn episodes_lists_library_with_metadata() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "hola mundo", 0, 1500), (1, "adios", 2000, 3000)],
    );
    write_sidecar(&env, "ep2", None, &[(0, "solo", 0, 900)]);

    let (status, body) = send(&env, get("/v2/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    let eps = body["episodes"].as_array().unwrap();
    assert_eq!(eps.len(), 2);
    assert_eq!(eps[0]["id"], "ep1");
    assert_eq!(eps[0]["lineCount"], 2);
    assert_eq!(eps[0]["durationMs"], 3000);
    assert_eq!(eps[1]["lang"], serde_json::Value::Null);
    let (_, selected) = send(&env, get("/v2/episodes?id=ep2")).await;
    assert_eq!(selected["episodes"], serde_json::json!([eps[1]]));
    let (_, missing) = send(&env, get("/v2/episodes?id=absent")).await;
    assert_eq!(missing["episodes"], serde_json::json!([]));
}

#[tokio::test]
async fn recent_recordings_page_by_language_without_repeating_a_cue() {
    let env = test_env();
    for (id, lang) in [("A/one", "ja"), ("two", "ja"), ("three", "es")] {
        write_sidecar(&env, id, Some(lang), &[(0, "line", 0, 1000)]);
    }
    let route = "/v2/library/recent-episodes?lang=ja&limit=1";
    let (status, first) = send(&env, get(route)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["episodes"].as_array().unwrap().len(), 1);
    let after = first["next"].as_str().unwrap();
    let cursor: String = after.bytes().map(|b| format!("%{b:02X}")).collect();
    let (_, second) = send(&env, get(&format!("{route}&after={cursor}"))).await;
    assert_ne!(first["episodes"][0]["id"], second["episodes"][0]["id"]);
    assert_eq!(second["episodes"][0]["lang"], "ja");
    assert!(second["next"].is_null());
}

#[tokio::test]
async fn episodes_lists_both_subfolder_and_flat_legacy_ids() {
    let env = test_env();
    // Flat legacy episode at the library root…
    write_sidecar(&env, "legacy-ep", Some("xx"), &[(0, "hola", 0, 1000)]);
    // …and two captured episodes nested under per-show folders.
    write_sidecar(
        &env,
        "My Show/Chapter One",
        Some("xx"),
        &[(0, "uno", 0, 1500), (1, "dos", 1500, 3300)],
    );
    write_sidecar(&env, "Other Show/Pilot", None, &[(0, "tres", 0, 700)]);

    let (status, body) = send(&env, get("/v2/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    let eps = body["episodes"].as_array().unwrap();
    let ids: Vec<&str> =
        eps.iter().map(|e| e["id"].as_str().unwrap()).collect();
    // Sorted by id; subfolder ids are the relative `<show>/<ep>` path.
    assert_eq!(
        ids,
        vec!["My Show/Chapter One", "Other Show/Pilot", "legacy-ep"]
    );

    let chapter = eps
        .iter()
        .find(|e| e["id"] == "My Show/Chapter One")
        .unwrap();
    assert_eq!(chapter["lineCount"], 2);
    assert_eq!(chapter["durationMs"], 3300);
}

#[tokio::test]
async fn synthesis_and_audio_resolve_a_subfolder_id() {
    let env = test_env();
    // A captured episode lives under `<library>/<show>/<ep>.*`.
    write_sidecar(
        &env,
        "My Show/Chapter One",
        Some("xx"),
        &[(0, "kotoba mono", 0, 2000)],
    );
    std::fs::write(env.state.audio_path("My Show/Chapter One"), b"0123456789")
        .unwrap();

    // The slash inside the id is sent percent-encoded (`%2F`) so it stays one
    // path segment for `{id}` to capture; axum decodes it back to "My Show/
    // Chapter One" in the Path extractor. Spaces are `%20`.
    let (status, body) = send(
        &env,
        get("/v2/episodes/My%20Show%2FChapter%20One/synthesis"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "synthesis body: {body}");
    assert_eq!(body["episodeId"], "My Show/Chapter One");
    assert_eq!(body["new"].as_array().unwrap().len(), 2); // kotoba mono

    // audio serves the nested file, with Range support.
    let (status, _) =
        send(&env, get("/v2/episodes/My%20Show%2FChapter%20One/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/v2/episodes/My%20Show%2FChapter%20One/audio")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"0123");
}

#[tokio::test]
async fn get_episode_returns_sidecar_and_404s_unknown() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, body) = send(&env, get("/v2/episodes/ep1")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lines"][0]["text"], "hola");

    let (status, _) = send(&env, get("/v2/episodes/nope")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn audio_serves_ranges() {
    let env = test_env();
    std::fs::write(env.state.audio_path("ep1"), b"0123456789").unwrap();

    let (status, _) = send(&env, get("/v2/episodes/ep1/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/v2/episodes/ep1/audio")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    // audio/mp4, NOT the extension-guessed audio/m4a — WebKit/AVFoundation
    // rejects the latter (the desktop webview's player broke on it).
    assert_eq!(
        res.headers().get(header::CONTENT_TYPE).unwrap(),
        "audio/mp4"
    );
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"0123");
}

// ── Events ───────────────────────────────────────────────────────────────

#[tokio::test]
async fn heard_writes_exposures_for_all_reportable_lemmas() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "mokuhi noise_wa keigo", 0, 2000)],
    );

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/heard",
            serde_json::json!({ "episodeId": "ep1",
                 "lineId": 0,
                 "mediaTimeMs": 500 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lemmas"], 2); // noise_wa filtered by the analyzer

    let store = env.state.store.lock().unwrap();
    // Exposures are stored as raw surface TokenEncounters (noise filtered out).
    let surfaces: std::collections::HashSet<String> = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| e.surface)
        .collect();
    assert_eq!(surfaces.len(), 2);
    assert!(surfaces.contains("mokuhi"));
    assert!(surfaces.contains("keigo"));
    assert!(!surfaces.contains("noise_wa"));
}

#[tokio::test]
async fn heard_404s_unknown_line() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/heard",
            serde_json::json!({ "episodeId": "ep1", "lineId": 9 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

fn session_body(id: &str, engaged_ms: i64) -> serde_json::Value {
    let started = 1_753_189_200_000_i64;
    serde_json::json!({
        "id": id,
        "kind": "watch",
        "lang": "xx",
        "source": "watch:netflix:81234567",
        "engagedMs": engaged_ms,
        "startedAtMs": started,
        "endedAtMs": started + engaged_ms,
        "tzOffsetMin": -180,
    })
}

#[tokio::test]
async fn session_stores_engaged_time_verbatim() {
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json("/v2/events/session", session_body("s1", 120_000)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["stored"], true);
    assert_eq!(body["engagedMs"], 120_000);

    let store = env.state.store.lock().unwrap();
    let pending = store.outbox(None).pending_sessions(10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].kind, savi_core::engagement::ActivityKind::Watch);
    assert_eq!(pending[0].engaged_ms, 120_000);
    assert_eq!(pending[0].source.as_deref(), Some("watch:netflix:81234567"));
    // The capture-time offset must survive — it can never be reconstructed.
    assert_eq!(pending[0].tz_offset_min, -180);
}

#[tokio::test]
async fn session_speech_stats_ride_the_route_to_the_outbox() {
    // SV-30 measured WPM, blackboxed across the whole local half: POST with
    // speech stats → stored → drained with the fields intact. An unknown
    // glossMode from a newer client degrades to absent instead of 4xx-ing.
    let env = test_env();

    let mut with_stats = session_body("s1", 120_000);
    with_stats["speakingMs"] = serde_json::json!(80_000);
    with_stats["spokenTokenCount"] = serde_json::json!(210);
    with_stats["glossMode"] = serde_json::json!("glossed");
    let (status, _) =
        send(&env, post_json("/v2/events/session", with_stats)).await;
    assert_eq!(status, StatusCode::OK);

    let mut unknown_mode = session_body("s2", 60_000);
    unknown_mode["glossMode"] = serde_json::json!("subliminal");
    let (status, _) =
        send(&env, post_json("/v2/events/session", unknown_mode)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, batch) = send(&env, get("/v2/outbox?limit=500")).await;
    let sessions = batch["sessions"].as_array().unwrap();
    let s1 = sessions.iter().find(|s| s["id"] == "s1").unwrap();
    assert_eq!(s1["speakingMs"], 80_000);
    assert_eq!(s1["spokenTokenCount"], 210);
    assert_eq!(s1["glossMode"], "glossed");
    let s2 = sessions.iter().find(|s| s["id"] == "s2").unwrap();
    assert!(
        s2.get("speakingMs").is_none_or(|v| v.is_null()),
        "no stats sent, none invented"
    );
    assert!(
        s2.get("glossMode").is_none_or(|v| v.is_null()),
        "unknown mode never stored"
    );
}

#[tokio::test]
async fn session_is_idempotent_on_the_client_id() {
    // The client owns the id precisely so a retry after a dropped response
    // lands on the same row instead of double-crediting minutes of learning.
    let env = test_env();

    for _ in 0..3 {
        let (status, _) = send(
            &env,
            post_json("/v2/events/session", session_body("dup", 60_000)),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    let store = env.state.store.lock().unwrap();
    let pending = store.outbox(None).pending_sessions(10).unwrap();
    assert_eq!(pending.len(), 1, "three posts, one row");
    assert_eq!(pending[0].engaged_ms, 60_000, "credit is not summed");
}

#[tokio::test]
async fn session_clamps_instead_of_rejecting() {
    let env = test_env();

    // An hour of credit inside a 5-minute-capped session.
    let mut over = session_body("over", 60 * 60_000);
    over["endedAtMs"] = serde_json::json!(1_753_189_200_000_i64 + 60 * 60_000);
    let (status, body) =
        send(&env, post_json("/v2/events/session", over)).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "clamped, never rejected — a 4xx would wedge the outbox"
    );
    assert_eq!(body["engagedMs"], savi_core::engagement::MAX_SESSION_MS);

    // Zero credit: accepted so the client acks, but nothing is kept.
    let (status, body) = send(
        &env,
        post_json("/v2/events/session", session_body("empty", 0)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["stored"], false);

    let store = env.state.store.lock().unwrap();
    let pending = store.outbox(None).pending_sessions(10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, "over");
}

#[tokio::test]
async fn session_rejects_an_unknown_kind_a_blank_id_and_missing_auth() {
    let env = test_env();

    let mut bad_kind = session_body("k", 1_000);
    bad_kind["kind"] = serde_json::json!("skimming");
    let (status, _) =
        send(&env, post_json("/v2/events/session", bad_kind)).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "an unknown kind is a client bug, not data"
    );

    let (status, _) = send(
        &env,
        post_json("/v2/events/session", session_body("  ", 1_000)),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/events/session")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(session_body("s", 1_000).to_string()))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    assert!(env
        .state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .pending_sessions(10)
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_session_reaches_the_cloud_through_the_outbox() {
    // Blackbox the whole local half of the sync path: write → drain → ack.
    let env = test_env();

    send(
        &env,
        post_json("/v2/events/session", session_body("s1", 90_000)),
    )
    .await;

    let (status, batch) = send(&env, get("/v2/outbox?limit=500")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(batch["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(batch["sessions"][0]["engagedMs"], 90_000);
    assert_eq!(batch["sessions"][0]["kind"], "watch");
    assert_eq!(batch["sessions"][0]["tzOffsetMin"], -180);

    let (status, _) = send(
        &env,
        post_json(
            "/v2/outbox/ack",
            serde_json::json!({ "sessionIds": ["s1"] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, drained) = send(&env, get("/v2/outbox?limit=500")).await;
    assert!(
        drained["sessions"].as_array().unwrap().is_empty(),
        "acked rows leave the outbox"
    );
}

#[tokio::test]
async fn watched_writes_exposures_from_raw_text() {
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "mokuhi noise_wa keigo",
                "source": "watch:netflix:81234567:84210",
                "occurredAtMs": 1_753_189_200_000_i64,
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"], 2); // noise_wa filtered by the analyzer

    let store = env.state.store.lock().unwrap();
    let encounters = store.encounters("xx").unwrap();
    assert_eq!(encounters.len(), 2);
    for e in &encounters {
        assert_eq!(e.source.as_deref(), Some("watch:netflix:81234567:84210"));
        assert_eq!(e.occurred_at_ms, 1_753_189_200_000);
    }
    let surfaces: std::collections::HashSet<&str> =
        encounters.iter().map(|e| e.surface.as_str()).collect();
    assert!(surfaces.contains("mokuhi") && surfaces.contains("keigo"));
}

#[tokio::test]
async fn watched_assigns_encounter_context_with_inline_gloss_winning() {
    use savi_core::encounter::EncounterContext;

    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "Mokuhi keigo hanasu wakaru",
                "glossedWords": ["mokuhi", "HANASU"],
                // hanasu in both lists → the inline label wins (passive);
                // wakaru only hovered → active lookup.
                "hoverGlossedWords": ["hanasu", "wakaru"],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"], 4);
    assert_eq!(body["glossed"], 2);
    assert_eq!(body["hoverGlossed"], 1);

    let store = env.state.store.lock().unwrap();
    let by_surface: std::collections::HashMap<String, EncounterContext> = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| (e.surface, e.encounter_context))
        .collect();
    assert_eq!(
        by_surface.get("Mokuhi"),
        Some(&EncounterContext::Glossed),
        "case-insensitive"
    );
    assert_eq!(by_surface.get("keigo"), Some(&EncounterContext::Bare));
    assert_eq!(
        by_surface.get("hanasu"),
        Some(&EncounterContext::Glossed),
        "inline wins over hover"
    );
    assert_eq!(
        by_surface.get("wakaru"),
        Some(&EncounterContext::HoverGlossed)
    );
}

#[tokio::test]
async fn watched_stores_gloss_labels_from_the_sv20_entry_shape() {
    use savi_core::encounter::EncounterContext;

    let env = test_env();

    // SV-20 extensions send {word, gloss} entries; the two shapes can mix
    // (an old hover list alongside a new glossed list).
    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "llevar nube keigo",
                "glossedWords": [{ "word": "llevar", "gloss": "to carry" }],
                "hoverGlossedWords": [{ "word": "nube", "gloss": "  cloud " },
                     "keigo"],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["glossed"], 1);
    assert_eq!(body["hoverGlossed"], 2);

    let store = env.state.store.lock().unwrap();
    let by_surface: std::collections::HashMap<
        String,
        (EncounterContext, Option<String>),
    > = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| (e.surface, (e.encounter_context, e.gloss)))
        .collect();
    assert_eq!(
        by_surface.get("llevar"),
        Some(&(EncounterContext::Glossed, Some("to carry".to_string())))
    );
    // Labels are trimmed; bare-string entries store context without a label.
    assert_eq!(
        by_surface.get("nube"),
        Some(&(EncounterContext::HoverGlossed, Some("cloud".to_string())))
    );
    assert_eq!(
        by_surface.get("keigo"),
        Some(&(EncounterContext::HoverGlossed, None))
    );
}

#[tokio::test]
async fn watched_route_stores_the_hover_dwell_it_was_given() {
    // The dwell is what lets Level 2 tell a deliberate lookup from a cursor
    // crossing the subtitle on its way elsewhere. An entry that omits it must
    // stay None rather than defaulting to zero: None means "no qualifying
    // dwell claimed" (old client, or a reveal the user mined from), and the
    // projection treats the two cases differently.
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "llevar nube keigo",
                "hoverGlossedWords": [
                    { "word": "llevar", "gloss": "to carry", "dwellMs": 1500 },
                    { "word": "nube", "gloss": "cloud", "dwellMs": 300 },
                    { "word": "keigo", "gloss": "honorifics" }
                ],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["hoverGlossed"], 3);

    let store = env.state.store.lock().unwrap();
    let by_surface: std::collections::HashMap<String, Option<i64>> = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| (e.surface, e.hover_dwell_ms))
        .collect();
    assert_eq!(by_surface.get("llevar"), Some(&Some(1500)));
    assert_eq!(by_surface.get("nube"), Some(&Some(300)));
    assert_eq!(by_surface.get("keigo"), Some(&None));
}

#[tokio::test]
async fn self_audio_route_holds_and_releases_ambient() {
    // The webview is the only thing that knows the reviewer is speaking (Web
    // Speech never touches the daemon), so it says so explicitly and keeps
    // saying so every few seconds while the sound lasts.
    let env = test_env();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/ambient/self-audio",
            serde_json::json!({ "playing": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(env.state.ambient_should_skip(
        "com.spotify.client",
        crate::tap::ProcessOwner::Other
    ));

    let (status, _) = send(
        &env,
        post_json(
            "/v2/ambient/self-audio",
            serde_json::json!({ "playing": false }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!env.state.ambient_should_skip(
        "com.spotify.client",
        crate::tap::ProcessOwner::Other
    ));
}

#[tokio::test]
async fn watched_defaults_source_and_occurred_at() {
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({ "lang": "xx", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"], 1);

    let store = env.state.store.lock().unwrap();
    let encounters = store.encounters("xx").unwrap();
    assert_eq!(encounters[0].source, None);
    assert!(encounters[0].occurred_at_ms > 0);
}

#[tokio::test]
async fn watched_rejects_bad_lang_blank_text_and_missing_auth() {
    let env = test_env();

    // Unknown analyzer → 400 (same contract as every analyzer-backed route).
    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({ "lang": "zz", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Blank text → 400, nothing stored.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({ "lang": "xx", "text": "   " }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(env
        .state
        .store
        .lock()
        .unwrap()
        .encounters("xx")
        .unwrap()
        .is_empty());

    // No credential → 401 like every other route.
    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/events/watched")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "lang": "xx", "text": "hola" }).to_string(),
        ))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn flag_skips_known_lemmas_and_reports_the_rest() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "shitteru shiranai shiranai", 0, 2000)],
    );
    {
        let store = env.state.store.lock().unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::marked_known("xx", "shitteru"))
            .unwrap();
    }

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/flag",
            serde_json::json!({ "episodeId": "ep1", "lineId": 0 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let flagged = body["flagged"].as_array().unwrap();
    assert_eq!(flagged.len(), 1);
    assert_eq!(flagged[0]["lemma"], "shiranai");
    assert_eq!(flagged[0]["reading"], "yomi-shiranai");

    let store = env.state.store.lock().unwrap();
    let actions = store.outbox(None).pending_actions(10).unwrap();
    assert_eq!(actions.iter().filter(|a| a.lemma == "shiranai").count(), 1);
    // Lemma-only actions (flag/mark-known) — no encounters, so the lemmatizer
    // is never consulted; `|_| None` is fine here.
    let buckets = savi_core::vocab::buckets(&*store, "xx", |_| None).unwrap();
    assert_eq!(buckets.get("shiranai").copied(), Some(Bucket::WordBox));
    assert_eq!(buckets.get("shitteru").copied(), Some(Bucket::Known));
}

#[tokio::test]
async fn mark_known_makes_lemma_invisible_to_synthesis() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "wakaru shiranai", 0, 2000)]);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/words/mark-known",
            serde_json::json!({ "lang": "xx", "lemma": "wakaru" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let (status, body) = send(&env, get("/v2/episodes/ep1/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["knownTokens"], 1);
    let new_lemmas: Vec<&str> = body["new"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["lemma"].as_str().unwrap())
        .collect();
    assert_eq!(new_lemmas, vec!["shiranai"]);
}

#[tokio::test]
async fn annotated_returns_tokens_with_lemmas_and_buckets() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "wakaru shiranai noise_x", 0, 2000)],
    );
    // Put shiranai in the word box (a flag promotes it).
    {
        let store = env.state.store.lock().unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("xx", "shiranai", None))
            .unwrap();
    }

    let (status, body) = send(&env, get("/v2/episodes/ep1/annotated")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "xx");
    let tokens = body["lines"][0]["tokens"].as_array().unwrap();
    // Three words plus the two spaces between them, re-emitted as inert gap
    // tokens so the surfaces still concatenate back to the line (offset-safe).
    assert_eq!(tokens.len(), 5);
    let joined: String =
        tokens.iter().map(|t| t["text"].as_str().unwrap()).collect();
    assert_eq!(joined, "wakaru shiranai noise_x");

    assert_eq!(tokens[0]["text"], "wakaru");
    assert_eq!(tokens[0]["lemma"], "wakaru");
    // Gap token between words: no lemma, no bucket — it never colors.
    assert_eq!(tokens[1]["text"], " ");
    assert!(tokens[1].get("lemma").is_none(), "gap token has no lemma");
    assert!(tokens[1].get("bucket").is_none(), "gap token has no bucket");
    // Flagged content word carries its bucket for coloring.
    assert_eq!(tokens[2]["text"], "shiranai");
    assert_eq!(body["rawTokens"], body["tokens"]);
    assert_eq!(tokens[2]["bucket"], "word_box");
    // noise_ → 記号 → non-reportable: no lemma, no bucket.
    assert_eq!(tokens[4]["text"], "noise_x");
    assert!(
        tokens[4].get("lemma").is_none(),
        "non-content token has no lemma"
    );
    assert!(
        tokens[4].get("bucket").is_none(),
        "non-content token has no bucket"
    );
    // ASCII surfaces carry no furigana reading (kanji-only).
    assert!(
        tokens[0].get("reading").is_none(),
        "no reading without kanji"
    );
}

#[tokio::test]
async fn annotated_400s_when_no_analyzer_for_the_language() {
    let env = test_env();
    // 'zz' has no registered analyzer → the player falls back to plain text.
    write_sidecar(&env, "ep1", Some("zz"), &[(0, "hola", 0, 1000)]);
    let (status, _) = send(&env, get("/v2/episodes/ep1/annotated")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn annotated_normalizes_track_language_variants() {
    let env = test_env();
    // The extension reports a CC variant; the base ("xx") has an analyzer, so
    // furigana/coloring still resolves (the real-world ja-CC case).
    write_sidecar(&env, "ep1", Some("xx-CC"), &[(0, "wakaru", 0, 1000)]);
    let (status, body) = send(&env, get("/v2/episodes/ep1/annotated")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "xx");
    assert_eq!(body["lines"][0]["tokens"][0]["text"], "wakaru");
}

#[tokio::test]
async fn synthesis_uses_default_lang_when_sidecar_has_none() {
    let env = test_env();
    write_sidecar(&env, "ep1", None, &[(0, "kotoba", 0, 1000)]);

    let (status, body) = send(&env, get("/v2/episodes/ep1/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lang"], "xx");
}

// ── Dictionary (embedded JMdict) ─────────────────────────────────────────

#[tokio::test]
async fn dict_looks_up_japanese_and_empties_other_languages() {
    let env = test_env();
    // 猫 (cat), percent-encoded.
    let (status, body) = send(&env, get("/v2/dict/ja/%E7%8C%AB")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["term"], "猫");
    let glosses: Vec<String> = body["entries"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|e| e["senses"].as_array().unwrap())
        .flat_map(|s| s["glosses"].as_array().unwrap())
        .map(|g| g.as_str().unwrap().to_lowercase())
        .collect();
    assert!(
        glosses.iter().any(|g| g.contains("cat")),
        "expected 'cat', got {glosses:?}"
    );

    // ja-CC normalizes to ja and still resolves.
    let (_, body) = send(&env, get("/v2/dict/ja-CC/%E7%8C%AB")).await;
    assert!(!body["entries"].as_array().unwrap().is_empty());

    // No dictionary for other languages yet → empty (graceful).
    let (status, body) = send(&env, get("/v2/dict/es/gato")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["entries"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn tokenize_splits_a_line_into_tokens() {
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/tokenize",
            serde_json::json!({ "lang": "xx", "text": "wakaru shiranai" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "xx");
    let tokens = body["tokens"].as_array().unwrap();
    // Two words plus the gap token for the space between them.
    assert_eq!(tokens.len(), 3);
    assert_eq!(tokens[0]["text"], "wakaru");
    assert_eq!(tokens[1]["text"], " ");
    assert_eq!(tokens[2]["text"], "shiranai");
    assert_eq!(body["rawTokens"], body["tokens"]);

    // No analyzer for the language → 400, so the extension shows no popup.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/tokenize",
            serde_json::json!({ "lang": "zz", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn segment_falls_back_to_rule_based_and_keeps_the_line_intact() {
    let env = test_env();
    // lang "xx" is non-Japanese → segment_line short-circuits to None (no
    // provider call, no network) → the endpoint returns the rule-based tokens.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/segment",
            serde_json::json!({ "lang": "xx", "text": "wakaru shiranai" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ai"], false);
    let tokens = body["tokens"].as_array().unwrap();
    assert_eq!(
        tokens.len(),
        3,
        "two words + the gap token, same as /v2/tokenize"
    );
    // Offset invariant at the HTTP boundary: surfaces join back to the line.
    let joined: String =
        tokens.iter().map(|t| t["text"].as_str().unwrap()).collect();
    assert_eq!(joined, "wakaru shiranai");

    // No analyzer for the language → 400 (matches /v2/tokenize).
    let (status, _) = send(
        &env,
        post_json(
            "/v2/segment",
            serde_json::json!({ "lang": "zz", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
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

fn ffmpeg_available() -> bool {
    crate::proc::tool("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn yt_dlp_available() -> bool {
    crate::proc::tool("yt-dlp")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tokio::test]
async fn ingest_condenses_and_registers_episode() {
    if !ffmpeg_available() {
        eprintln!("skipping ingest test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let work = tempfile::tempdir().unwrap();

    let audio = work.path().join("source.wav");
    let status = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-y"])
        .arg(&audio)
        .output()
        .unwrap();
    assert!(status.status.success());

    let srt = work.path().join("ep.srt");
    std::fs::write(
        &srt,
        "1\n00:00:01,000 --> 00:00:02,500\nhola mundo\n\n2\n00:00:05,000 --> \
             00:00:06,000\nadios amigo\n",
    )
    .unwrap();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest",
            serde_json::json!({
                "episodeId": "ep-test",
                "subtitlePath": srt,
                "audioPath": audio,
                "title": "Test Episode",
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["totalLines"], 2);

    // Sidecar metadata patched + episode listed.
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let eps = listing["episodes"].as_array().unwrap();
    assert_eq!(eps.len(), 1);
    assert_eq!(eps[0]["title"], "Test Episode");
    assert_eq!(eps[0]["lang"], "xx");
    assert!(env.state.audio_path("ep-test").exists());

    // And the loop closes: synthesis works on the ingested episode.
    let (status, report) =
        send(&env, get("/v2/episodes/ep-test/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    // hola mundo adios amigo
    assert_eq!(report["new"].as_array().unwrap().len(), 4);
}

// ── YouTube ingest ───────────────────────────────────────────────────────

/// The validation half of `/v2/ingest/youtube`: everything that must be
/// rejected before a byte crosses the network. No yt-dlp, no connection — that
/// is the point, a bad request must never reach the child process.
#[tokio::test]
async fn youtube_ingest_rejects_bad_urls_before_reaching_the_network() {
    let env = test_env();
    for url in [
        "https://vimeo.com/123456",
        "https://www.youtube.com/playlist?list=PLabc",
        "--write-subs",
        "file:///etc/passwd",
        "",
    ] {
        let (status, body) = send(
            &env,
            post_json("/v2/ingest/youtube", serde_json::json!({ "url": url })),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "url {url:?} → body: {body}"
        );
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("not a YouTube video"),
            "url {url:?} → body: {body}"
        );
    }
}

#[tokio::test]
async fn youtube_ingest_rejects_a_traversing_episode_id() {
    let env = test_env();
    for bad_id in ["../escape", "a/b/c", ".hidden"] {
        let (status, body) = send(
            &env,
            post_json(
                "/v2/ingest/youtube",
                serde_json::json!({ "url": "dQw4w9WgXcQ",
                     "episodeId": bad_id }),
            ),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "id {bad_id:?} → body: {body}"
        );
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("invalid episode id"),
            "id {bad_id:?} → body: {body}"
        );
    }
}

#[tokio::test]
async fn youtube_ingest_requires_a_credential() {
    let env = test_env();
    let request = Request::builder()
        .method("POST")
        .uri("/v2/ingest/youtube")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"url":"dQw4w9WgXcQ"}"#))
        .unwrap();
    let response = build_router(env.state.clone())
        .oneshot(request)
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::UNAUTHORIZED,
        "loopback is not a trust boundary"
    );
}

/// The real thing, end to end: YouTube → condensed episode → served audio.
///
/// Gated on `SAVI_YOUTUBE_E2E=1` plus yt-dlp and ffmpeg, because it hits the
/// network and downloads a few MB. The fixture has genuine author-uploaded
/// Japanese captions, so it also exercises the human-trust tier.
#[tokio::test]
async fn youtube_ingest_end_to_end_against_the_real_service() {
    if std::env::var("SAVI_YOUTUBE_E2E").as_deref() != Ok("1") {
        eprintln!("skipping youtube e2e: set SAVI_YOUTUBE_E2E=1 to run");
        return;
    }
    if !ffmpeg_available() || !yt_dlp_available() {
        eprintln!("skipping youtube e2e: ffmpeg/yt-dlp not on PATH");
        return;
    }
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest/youtube",
            serde_json::json!({
                "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "lang": "ja"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    assert_eq!(body["episodeId"], "yt-dQw4w9WgXcQ");
    assert_eq!(body["videoId"], "dQw4w9WgXcQ");
    assert_eq!(
        body["captionTrust"], "human",
        "this video has author-uploaded ja captions"
    );
    assert_eq!(body["captionLangTag"], "ja");
    assert_eq!(
        body["collapsedCues"], 0,
        "human captions are never collapsed"
    );
    assert!(body["totalLines"].as_u64().unwrap() > 10, "body: {body}");

    // Timeline-true: the audio is the video we asked for, and the condensed
    // dialogue is a strict subset of it.
    let video_ms = body["videoDurationMs"].as_i64().unwrap();
    let source_ms = body["sourceDurationMs"].as_i64().unwrap();
    let kept_ms = body["keptDurationMs"].as_i64().unwrap();
    assert!(
        (video_ms - source_ms).abs() < 2000,
        "video {video_ms} vs audio {source_ms}"
    );
    assert!(
        kept_ms > 0 && kept_ms < source_ms,
        "kept {kept_ms} of {source_ms}"
    );

    // Deliverables exist; the scratch download does not.
    assert!(
        env.state.audio_path("yt-dQw4w9WgXcQ").exists(),
        "condensed m4a"
    );
    assert!(
        !env.state
            .config
            .library_dir
            .join(".youtube")
            .join("dQw4w9WgXcQ")
            .exists(),
        "the raw full-length download must not be left behind"
    );

    // Provenance landed in the sidecar.
    let sidecar = env.state.load_sidecar("yt-dQw4w9WgXcQ").unwrap();
    assert_eq!(sidecar.caption_trust.as_deref(), Some("human"));
    assert_eq!(sidecar.lang.as_deref(), Some("ja"));
    assert_eq!(
        sidecar.source.as_deref(),
        Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    );
    assert!(sidecar.title.is_some());

    // And the loop closes: listed, and the condensed audio is servable.
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let ids: Vec<&str> = listing["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["yt-dQw4w9WgXcQ"]);

    let (status, _) =
        send(&env, get("/v2/episodes/yt-dQw4w9WgXcQ/audio")).await;
    assert_eq!(status, StatusCode::OK, "condensed audio must be servable");
}

/// The rolling-window collapse against **real** YouTube ASR.
///
/// This is the one thing synthetic fixtures cannot prove: YouTube's auto-
/// caption format is live, and if the collapse stops matching it the failure is
/// silent — duplicated text quietly inflating every per-lemma exposure count.
///
/// It drives `download` + `normalize_subtitles` directly with a forced `Auto`
/// track rather than going through the route, because `choose_track` rightly
/// prefers human captions and most durable test videos have them. Asserting on
/// the *invariant* (no cue restates its predecessor) rather than on specific
/// strings keeps it from rotting when YouTube re-runs its ASR.
#[tokio::test]
async fn youtube_rolling_window_collapse_against_real_asr() {
    if std::env::var("SAVI_YOUTUBE_E2E").as_deref() != Ok("1") {
        eprintln!("skipping youtube asr e2e: set SAVI_YOUTUBE_E2E=1 to run");
        return;
    }
    if !yt_dlp_available() {
        eprintln!("skipping youtube asr e2e: yt-dlp not on PATH");
        return;
    }
    use crate::youtube::{self, CaptionTrust, TrackChoice};

    let dir = tempfile::tempdir().unwrap();
    let track = TrackChoice {
        lang_tag: "en".into(),
        trust: CaptionTrust::Auto,
    };
    // Subtitles only — no audio needed to test the caption normalization.
    let subs = tokio::task::spawn_blocking({
        let dir = dir.path().to_path_buf();
        move || youtube::download_subtitles_only("dQw4w9WgXcQ", &track, &dir)
    })
    .await
    .unwrap()
    .expect("download real auto-captions");

    let raw = crate::condense::parse_subtitles(
        &std::fs::read_to_string(&subs).unwrap(),
    )
    .unwrap();
    assert!(
        raw.len() > 20,
        "expected a real ASR track, got {} cues",
        raw.len()
    );

    let (normalized, removed) =
        youtube::normalize_subtitles(&subs, CaptionTrust::Auto)
            .expect("normalize");
    assert!(
        removed > 0,
        "real ASR always has rolling windows to collapse ({} cues)",
        raw.len()
    );

    let collapsed = crate::condense::parse_subtitles(
        &std::fs::read_to_string(&normalized).unwrap(),
    )
    .unwrap();
    assert!(
        !collapsed.is_empty(),
        "collapse must not empty the transcript"
    );

    // The invariant the collapse exists to guarantee.
    //
    // `starts_with` alone is too weak, which is how a real duplication bug hid
    // behind this test: after a growth step the previous KEPT cue is only the
    // suffix the window grew by, so a re-emitted accumulated window ("hello
    // world this is next indeed" following "this is next") does not START with
    // it and slips through — it CONTAINS it. Length-guarded so a genuinely
    // repeated short word (「うん」) isn't mistaken for duplication.
    for pair in collapsed.windows(2) {
        let (previous, current) = (&pair[0].text, &pair[1].text);
        assert_ne!(
            previous, current,
            "adjacent duplicate survived the collapse"
        );
        assert!(
            !current.starts_with(previous.as_str()),
            "a rolling window survived uncollapsed: {previous:?} then \
                 {current:?}"
        );
        if previous.chars().count() >= 6 {
            assert!(
                !current.contains(previous.as_str()),
                "a re-emitted accumulated window survived: {previous:?} inside \
                     {current:?}"
            );
        }
    }

    // Collapsing an already-collapsed track is a no-op on real data too.
    let twice = youtube::collapse_rolling_captions(&collapsed);
    assert_eq!(
        twice.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(),
        collapsed
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>(),
        "collapse must be idempotent on live ASR"
    );
    // Bridge cues are gone: every kept cue carries real duration.
    for line in &collapsed {
        assert!(
            line.end_ms > line.start_ms,
            "zero-width cue survived: {line:?}"
        );
    }
    eprintln!(
        "real ASR: {} raw cues → {} collapsed ({removed} removed)",
        raw.len(),
        collapsed.len()
    );
}

/// Asking for a language the video only has via ASR-translation must be
/// refused with an explanation, not silently ingested.
#[tokio::test]
async fn youtube_ingest_refuses_a_machine_translated_track() {
    if std::env::var("SAVI_YOUTUBE_E2E").as_deref() != Ok("1")
        || !yt_dlp_available()
    {
        eprintln!(
            "skipping youtube translated-track test: set SAVI_YOUTUBE_E2E=1"
        );
        return;
    }
    let env = test_env();
    // The fixture has human de/en/es/ja/pt tracks. Welsh is not among them,
    // and auto-Welsh is a translation of English ASR — so both tiers refuse.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest/youtube",
            serde_json::json!({ "url": "dQw4w9WgXcQ",
                 "lang": "cy",
                 "allowAutoCaptions": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {body}");
    let error = body["error"].as_str().unwrap();
    assert!(
        error.contains("machine-TRANSLATED"),
        "expected a translation refusal: {error}"
    );
}

fn scoped(mut req: Request<Body>, handle: &str) -> Request<Body> {
    req.headers_mut()
        .insert("x-savi-outbox", handle.parse().unwrap());
    req
}

#[tokio::test]
async fn outbox_keeps_verified_events_with_their_original_account() {
    let env = test_env();
    let url = "https://cloud.invalid";
    let a = env.state.outbox.bind(url, "alice");
    provision_owner(&env, "alice").await;
    let jwt = auth_jwt::test_keys::token("alice");
    let session = "/v2/events/session";
    let read = || get("/v2/outbox?limit=1");
    let ack = |body| post_json("/v2/outbox/ack", body);
    let local = session_body("local", 90_000);
    send(&env, post_json(session, local)).await;
    let events = [
        (session, session_body("alice-1", 90_000)),
        (
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx", "text": "mokuhi",
                "source": "watch:demo:11",
                "occurredAtMs": 1_753_189_200_000_i64,
            }),
        ),
        (
            "/v2/words/mark-known",
            serde_json::json!({
                "lang": "xx", "lemma": "mokuhi",
            }),
        ),
    ];
    for (path, event) in events {
        let req = post_json_split(path, &jwt, event);
        assert_eq!(send(&env, req).await.0, StatusCode::OK);
    }
    let (_, first) = send(&env, scoped(read(), &a)).await;
    for key in ["encounters", "actions", "sessions"] {
        assert_eq!(first[key].as_array().unwrap().len(), 1, "{key}");
    }
    assert_eq!(first["sessions"][0]["id"], "alice-1");
    let ids = serde_json::json!({
        "encounterIds": [first["encounters"][0]["id"]],
        "actionIds": [first["actions"][0]["id"]],
        "sessionIds": ["alice-1", "local"],
    });

    let b = env.state.outbox.bind(url, "bob");
    // The previous trust pin still verifies Alice during the switch.
    let late = post_json_split(session, &jwt, session_body("late", 90_000));
    send(&env, late).await;
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    for id in ["alice-1", "bob-1"] {
        let req = post_json_split(session, &bob, session_body(id, 90_000));
        send(&env, req).await;
    }
    let blocked = StatusCode::FORBIDDEN;
    assert_eq!(send(&env, read()).await.0, blocked);
    assert_eq!(send(&env, scoped(read(), &a)).await.0, blocked);
    let stale = scoped(ack(ids.clone()), &a);
    assert_eq!(send(&env, stale).await.0, blocked);
    let (_, second) = send(&env, scoped(read(), &b)).await;
    assert_eq!(second["sessions"][0]["id"], "bob-1");
    assert_eq!(second["actions"], serde_json::json!([]));
    assert_eq!(second["encounters"], serde_json::json!([]));
    send(&env, scoped(ack(ids.clone()), &b)).await;

    let other = env.state.outbox.bind("https://other.invalid", "alice");
    let (_, other) = send(&env, scoped(read(), &other)).await;
    assert_eq!(other["sessions"], serde_json::json!([]));
    let back = env.state.outbox.bind(url, "alice");
    assert_eq!(send(&env, scoped(read(), &back)).await.1, first);
    send(&env, scoped(ack(ids), &back)).await;
    let (_, after) = send(&env, scoped(read(), &back)).await;
    for key in ["encounters", "actions", "sessions"] {
        assert_eq!(after[key], serde_json::json!([]));
    }
    env.state.outbox.clear();
    assert_eq!(send(&env, scoped(read(), &back)).await.0, blocked);
    for req in [
        read(),
        ack(serde_json::json!({"sessionIds": ["local"]})),
        get_split("/v2/outbox", &bob),
        post_json_split(
            "/v2/outbox/ack",
            &bob,
            serde_json::json!({"sessionIds": ["local"]}),
        ),
    ] {
        assert_eq!(send(&env, req).await.0, blocked);
    }
    let store = env.state.store.lock().unwrap();
    assert_eq!(store.outbox(None).pending_sessions(10).unwrap().len(), 2);
}

async fn expect_request_waiting(
    mut request: std::pin::Pin<&mut impl std::future::Future>,
) {
    std::future::poll_fn(|cx| {
        assert!(request.as_mut().poll(cx).is_pending());
        std::task::Poll::Ready(())
    })
    .await;
}

#[tokio::test]
async fn outbox_queues_verified_extension_events_during_startup_recovery() {
    let env = test_env();
    provision_owner(&env, "alice").await;
    env.state.outbox.clear();
    let jwt = auth_jwt::test_keys::token("alice");
    let session = "/v2/events/session";
    let daemon_base = &env.state.config.cloud_url;
    let sync_base = "http://127.0.0.1:8083";
    assert_ne!(daemon_base, sync_base);
    let engagement = send(
        &env,
        post_json_split(session, &jwt, session_body("verified", 90_000)),
    );
    let watched = send(
        &env,
        post_json_split(
            "/v2/events/watched",
            &jwt,
            serde_json::json!({
                "lang": "xx", "text": "mokuhi", "source": "watch:fixture:1",
            }),
        ),
    );
    tokio::pin!(engagement, watched);
    expect_request_waiting(engagement.as_mut()).await;
    expect_request_waiting(watched.as_mut()).await;

    assert!(env.state.outbox.configure_cloud_base(sync_base));
    assert!(!env
        .state
        .outbox
        .configure_cloud_base("http://localhost:8083"));
    assert!(!env.state.outbox.matches_cloud_base(daemon_base));
    let (engagement, watched) = tokio::join!(engagement, watched);
    assert_eq!(engagement.0, StatusCode::OK);
    assert_eq!(watched.0, StatusCode::OK);
    assert_eq!(
        send(&env, post_json(session, session_body("unverified", 90_000)))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(send(&env, get("/v2/outbox")).await.0, StatusCode::FORBIDDEN);
    let other = env.state.outbox.bind(daemon_base, "alice");
    let (_, batch) = send(&env, scoped(get("/v2/outbox"), &other)).await;
    assert_eq!(batch["sessions"], serde_json::json!([]));
    let alice = env.state.outbox.bind(sync_base, "alice");
    let (_, batch) = send(&env, scoped(get("/v2/outbox"), &alice)).await;
    assert_eq!(batch["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(batch["sessions"][0]["id"], "verified");
    assert_eq!(batch["encounters"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn outbox_rejects_waiting_extension_write_after_account_switch() {
    let env = test_env();
    provision_owner(&env, "alice").await;
    env.state.outbox.clear();
    let jwt = auth_jwt::test_keys::token("alice");
    let pending = send(
        &env,
        post_json_split(
            "/v2/events/session",
            &jwt,
            session_body("original", 90_000),
        ),
    );
    tokio::pin!(pending);
    expect_request_waiting(pending.as_mut()).await;

    let base = "http://127.0.0.1:8083";
    let bob = env.state.outbox.bind(base, "bob");
    provision_owner(&env, "bob").await;
    assert!(env.state.outbox.configure_cloud_base(base));
    assert_eq!(pending.await.0, StatusCode::CONFLICT);
    let (_, batch) = send(&env, scoped(get("/v2/outbox"), &bob)).await;
    assert_eq!(batch["sessions"], serde_json::json!([]));
    let store = env.state.store.lock().unwrap();
    assert!(store.outbox(None).pending_sessions(10).unwrap().is_empty());
}

#[tokio::test]
async fn outbox_wait_times_out_without_guessing_a_destination() {
    let env = test_env();
    env.state.outbox.clear();
    env.state
        .outbox
        .wait_for_cloud_base(std::time::Duration::ZERO)
        .await;
    assert!(env.state.outbox.extension_producer("alice").is_err());
}

#[tokio::test]
async fn outbox_delayed_trust_cannot_replace_the_current_account() {
    let env = test_env();
    env.state.outbox.provisioning("bob".into());
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    let body = serde_json::json!({"episodeId":"ep", "lineId":0});
    for path in ["/v2/events/heard", "/v2/events/flag"] {
        let mut req = post_json(path, body.clone());
        req.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer {bob}").parse().unwrap(),
        );
        assert_eq!(send(&env, req).await.0, StatusCode::CONFLICT);
    }
    env.state.outbox.bind("test", "bob");
    let late = post_json(
        "/v2/auth/trust",
        serde_json::json!({
            "jwks": auth_jwt::test_keys::jwks(), "ownerSub": "alice",
        }),
    );
    assert_eq!(send(&env, late).await.0, StatusCode::CONFLICT);
    assert_eq!(env.state.trust.verified_subject(&bob).unwrap(), "bob");
}

#[tokio::test]
async fn outbox_rejects_a_stale_desktop_session() {
    let env = test_env();
    send(
        &env,
        post_json("/v2/events/session", session_body("local", 90_000)),
    )
    .await;
    let mut stale = get("/v2/outbox");
    stale
        .headers_mut()
        .insert("x-savi-outbox", "expired".parse().unwrap());
    assert_eq!(send(&env, stale).await.0, StatusCode::FORBIDDEN);
    let (_, local) = send(&env, get("/v2/outbox")).await;
    assert_eq!(local["sessions"][0]["id"], "local");
}

#[tokio::test]
async fn outbox_drains_pending_events_and_ack_clears_them() {
    // Push-only sync: the client drains the daemon's outbox and pushes to the
    // cloud itself (the daemon never talks to the cloud). The word report is
    // read from the cloud, not the daemon.
    let env = test_env();
    {
        let store = env.state.store.lock().unwrap();
        store
            .outbox(None)
            .insert_encounter(&TokenEncounter::new("xx", "ganbaru", None))
            .unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("xx", "yameru", None))
            .unwrap();
    }

    let (status, batch) = send(&env, get("/v2/outbox")).await;
    assert_eq!(status, StatusCode::OK, "body: {batch}");
    assert_eq!(batch["encounters"].as_array().unwrap().len(), 1);
    assert_eq!(batch["actions"].as_array().unwrap().len(), 1);
    let enc_id = batch["encounters"][0]["id"].as_str().unwrap().to_string();
    let act_id = batch["actions"][0]["id"].as_str().unwrap().to_string();

    // Ack the ids the cloud accepted → the outbox is empty.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/outbox/ack",
            serde_json::json!({ "encounterIds": [enc_id],
                 "actionIds": [act_id] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, batch2) = send(&env, get("/v2/outbox")).await;
    assert!(batch2["encounters"].as_array().unwrap().is_empty());
    assert!(batch2["actions"].as_array().unwrap().is_empty());
}

// ── Static player serving ────────────────────────────────────────────────

#[tokio::test]
async fn static_spa_serves_unauthenticated_with_index_fallback() {
    let env = test_env();
    let static_dir = tempfile::tempdir().unwrap();
    std::fs::write(static_dir.path().join("index.html"), "<html>savi</html>")
        .unwrap();

    let app =
        build_app(env.state.clone(), Some(static_dir.path().to_path_buf()));

    // Shell loads with no token…
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // …including SPA route fallback to index.html…
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/episodes/ep1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // …while the API stays tokened.
    let res = app
        .oneshot(
            Request::builder()
                .uri("/v2/episodes")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

// ── Recap reel ───────────────────────────────────────────────────────────

fn syn_entry(
    lemma: &str,
    occurrences: u64,
    line_indexes: &[u32],
) -> SynthesisEntry {
    SynthesisEntry {
        lemma: lemma.into(),
        reading: None,
        pos: "名詞".into(),
        occurrences,
        line_indexes: line_indexes.to_vec(),
        bucket: Some(Bucket::WordBox),
    }
}

fn box_summary(
    lemma: &str,
    graduation_candidate: bool,
) -> savi_core::vocab::LemmaSummary {
    savi_core::vocab::LemmaSummary {
        lemma: lemma.into(),
        exposures: 0,
        exposure_days: 0,
        last_seen_ms: 0,
        graduation_candidate,
    }
}

fn empty_synthesis() -> EpisodeSynthesis {
    EpisodeSynthesis {
        episode_id: "ep1".into(),
        lang: "xx".into(),
        reportable_tokens: 0,
        known_tokens: 0,
        new: vec![],
        word_box: vec![],
    }
}

#[test]
fn recap_selection_prefers_graduation_candidates_then_frequency() {
    let mut synthesis = empty_synthesis();
    // synthesize() emits word_box occurrences-desc; c is the rarest but a
    // graduation candidate, so it jumps the queue.
    synthesis.word_box = vec![
        syn_entry("a", 5, &[3, 4]),
        syn_entry("b", 3, &[1]),
        syn_entry("c", 1, &[9]),
    ];
    let report = BucketReport {
        new: vec![],
        word_box: vec![box_summary("c", true)],
    };

    let words = select_recap_words(&synthesis, &report, 2);
    assert_eq!(
        words,
        vec![
            recap::RecapWord {
                lemma: "c".into(),
                line_index: 9
            },
            recap::RecapWord {
                lemma: "a".into(),
                line_index: 3
            }, // FIRST line index
        ]
    );
}

#[test]
fn recap_selection_falls_back_to_new_entries_when_word_box_is_empty() {
    let mut synthesis = empty_synthesis();
    synthesis.new = vec![syn_entry("x", 4, &[2]), syn_entry("y", 1, &[5])];
    let report = BucketReport {
        new: vec![],
        word_box: vec![],
    };

    let words = select_recap_words(&synthesis, &report, 8);
    assert_eq!(
        words,
        vec![
            recap::RecapWord {
                lemma: "x".into(),
                line_index: 2
            },
            recap::RecapWord {
                lemma: "y".into(),
                line_index: 5
            },
        ]
    );
    assert_eq!(select_recap_words(&synthesis, &report, 1).len(), 1);
}

#[tokio::test]
async fn recap_builds_reel_from_flagged_words_and_serves_it_with_ranges() {
    if !ffmpeg_available() {
        eprintln!("skipping recap test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let work = tempfile::tempdir().unwrap();

    // Ingest a synthetic episode (same fixture as the ingest test).
    let audio = work.path().join("source.wav");
    let status = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-y"])
        .arg(&audio)
        .output()
        .unwrap();
    assert!(status.status.success());
    let srt = work.path().join("ep.srt");
    std::fs::write(
        &srt,
        "1\n00:00:01,000 --> 00:00:02,500\nhola mundo\n\n2\n00:00:05,000 --> \
             00:00:06,000\nadios amigo\n",
    )
    .unwrap();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest",
            serde_json::json!({
                "episodeId": "ep-recap",
                "subtitlePath": srt,
                "audioPath": audio,
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    // Flag line 0 → word box {hola, mundo} drives the selection.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/flag",
            serde_json::json!({ "episodeId": "ep-recap", "lineId": 0 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/episodes/ep-recap/recap",
            serde_json::json!({ "limit": 8, "repeat": 2 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let words: Vec<&str> = body["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w.as_str().unwrap())
        .collect();
    assert_eq!(words, vec!["hola", "mundo"]);
    // Both words ride line 0 (condensed window [0, 2000]): per word
    // 2000 + 400 + 2000 = 4400; plus one 900 word gap → 9700 ms planned.
    let duration = body["durationMs"].as_i64().unwrap();
    assert!((duration - 9700).abs() <= 400, "durationMs was {duration}");
    assert!(
        env.state.recap_audio_path("ep-recap").is_file(),
        "recap m4a must exist"
    );

    // Served like episode audio: 200, and 206 on a Range request.
    let (status, _) =
        send(&env, get("/v2/episodes/ep-recap/recap/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/v2/episodes/ep-recap/recap/audio")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(bytes.len(), 4);
}

#[tokio::test]
async fn recap_audio_404s_when_no_recap_was_built() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, _) = send(&env, get("/v2/episodes/ep1/recap/audio")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // And building a recap for an unknown episode 404s too.
    let (status, _) = send(
        &env,
        post_json("/v2/episodes/nope/recap", serde_json::json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn recap_400s_when_episode_has_no_recap_worthy_words() {
    let env = test_env();
    // Only noise tokens → synthesis new AND word box are both empty.
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "noise_wa noise_desu", 0, 1000)],
    );

    let (status, body) = send(
        &env,
        post_json("/v2/episodes/ep1/recap", serde_json::json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {body}");
}

// ── Capture session routes ───────────────────────────────────────────────

#[tokio::test]
async fn capture_session_through_routes_produces_an_episode() {
    if !ffmpeg_available() {
        eprintln!("skipping capture route test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    let work = tempfile::tempdir().unwrap();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "netflix:cap-route-ep",
                "show": "Demo Show",
                "showId": "netflix:99001122",
                "title": "Captured",
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    // captureId is the deterministic safe() key of the episodeId.
    assert_eq!(capture_id, "netflix_cap-route-ep");

    // One 4s tone segment at media time 0, posted as two chunks.
    let wav = work.path().join("seg.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-y"])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    let bytes = std::fs::read(&wav).unwrap();
    let (a, b) = bytes.split_at(bytes.len() / 2);
    for part in [a, b] {
        let req = Request::builder()
            .method("POST")
            .uri(format!(
                "/v2/capture/chunk?captureId={capture_id}\
                 &segmentId=s0&mediaTimeMs=0&rate=1"
            ))
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .header(header::CONTENT_TYPE, "audio/wav")
            .body(Body::from(part.to_vec()))
            .unwrap();
        let (status, _) = send(&env, req).await;
        assert_eq!(status, StatusCode::OK);
    }

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "finish body: {body}");
    assert_eq!(body["segmentsStitched"], 1);
    assert_eq!(body["totalLines"], 1);
    // finish reports the relative library id `<show>/<episode>` (sanitized).
    assert_eq!(body["episodeId"], "Demo Show/Captured");

    // The captured episode is a first-class library citizen under its show
    // folder (not a flat root file), carrying the VERBATIM show name.
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let captured = listing["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "Demo Show/Captured")
        .unwrap_or_else(|| panic!("episode missing from listing: {listing}"));
    assert_eq!(captured["show"], "Demo Show");
    assert_eq!(
        captured["showId"], "netflix:99001122",
        "stable grouping id survives the pipeline"
    );

    // Finishing twice is a clean 404, not a panic.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn capture_start_focuses_the_hub_and_finish_unfocuses() {
    use crate::tap::hub::{HubCaptureSource, ProcessHandle, TapHub};
    use crate::tap::{AudioChunk, CaptureSource};

    // A hub whose "system" has one Chrome process backed by a chunk source.
    struct FakeTap;
    impl CaptureSource for FakeTap {
        fn name(&self) -> &'static str {
            "fake"
        }
        fn start(&mut self) -> Result<(), crate::tap::CaptureError> {
            Ok(())
        }
        fn stop(&mut self) {}
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            None
        }
    }
    let hub = TapHub::new(
        Box::new(|_| Ok(Box::new(FakeTap))),
        Box::new(|| {
            vec![ProcessHandle {
                id: 7,
                bundle_id: "com.google.Chrome.helper".into(),
                owner: crate::tap::ProcessOwner::Other,
            }]
        }),
    );

    let factory_hub = hub.clone();
    let env = capture_test_env_with_factory(Box::new(move |hint| {
        Box::new(HubCaptureSource::new(
            factory_hub.clone(),
            crate::tap::browser_prefixes(hint),
        ))
    }));

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-hub-focus", "audio": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["audio"]["state"], "recording", "body: {body}");
    assert!(
        hub.is_focused(),
        "capture start must focus the hub synchronously"
    );
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // No audio arrived (fake tap yields nothing) → transcript-only finish.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["transcriptOnly"], true);

    // The engine's stop drops the focus handle on its own thread; give it a
    // beat.
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(5);
    while hub.is_focused() {
        assert!(
            std::time::Instant::now() < deadline,
            "hub must unfocus after finish"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    hub.shutdown();
}

/// A session that ANNOUNCED audio segments and then lost every one must not
/// finish as if recording had been off. It still keeps the transcript
/// (`transcriptOnly: true` — the subtitles are real and useful), but the
/// response names the loss (`audioLost`) and the warning channel fires, so
/// the extension console and analytics both see it. Before this, a daemon
/// restart mid-capture routinely produced exactly this — segments in the
/// manifest, files never written — and the only trace was ffmpeg lines in a
/// log nobody was reading.
#[tokio::test]
async fn finish_names_lost_audio_instead_of_finishing_quietly() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-lost-audio", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(body["audio"]["state"], "recording");

    // Announce a segment (the fake tap writes no audio, so the placeholder
    // stays empty), then delete its file behind the daemon's back — the state
    // a crashed previous process leaves for a restarted one to resume.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id, "seq": 1,
                "ops": [
                    {"op": "segment-start",
                         "segment": {"segmentId": "s0",
                         "mediaTimeMs": 0,
                         "rate": 1.0}},
                    {"op": "segment-end"}
                ]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let wav = capture::CaptureManager::global(&env.state.config.library_dir)
        .root()
        .join(&capture_id)
        .join("s0.wav");
    assert!(wav.exists(), "precondition: announce created the file");
    std::fs::remove_file(&wav).unwrap();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    // The transcript is kept...
    assert_eq!(body["transcriptOnly"], true, "body: {body}");
    assert_eq!(body["totalLines"], 1);
    // ...and the loss is NAMED, with the counts.
    let lost = body["audioLost"]
        .as_str()
        .unwrap_or_else(|| panic!("audioLost missing: {body}"));
    assert!(lost.contains("recorded 1 audio segment"), "{lost}");
    assert!(lost.contains("1 missing on disk"), "{lost}");
    assert!(lost.contains("Audio for this session is lost"), "{lost}");
}

/// The quiet counterpart: audio was simply never on — no segments announced —
/// so a transcript-only finish is the expected outcome and says nothing about
/// loss. Guards against the fix above turning every audio-less finish loud.
#[tokio::test]
async fn finish_with_audio_off_stays_quiet() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-off", "audio": false }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({ "captureId": capture_id,
                 "content": "1\n00:00:00,500 --> 00:00:02,000\nhi\n",
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["transcriptOnly"], true);
    assert!(
        body["audioLost"].is_null(),
        "audio was never on — nothing was lost: {body}"
    );
}

/// Which diagnostics are on by default.
///
/// The capture path prints one line per capture at each end (armed / stored)
/// and one per SEGMENT — a few dozen an episode. The per-segment line earns its
/// keep while you are proving audio works at all and is noise once it does, so
/// it sits behind an env switch while the once-per-capture bookends stay on.
///
/// The parsing is tested rather than the reader: the reader caches in a
/// `OnceLock`, so a process can only observe one value of the variable.
#[test]
fn verbose_diagnostics_are_off_unless_asked_for() {
    use crate::verbose_from_env;

    assert!(!verbose_from_env(None), "silent by default");
    assert!(
        !verbose_from_env(Some("")),
        "an empty value is not a request"
    );
    assert!(
        !verbose_from_env(Some("0")),
        "0 turns it off, the way a person expects"
    );
    assert!(!verbose_from_env(Some("false")), "so does false");

    assert!(verbose_from_env(Some("1")));
    assert!(verbose_from_env(Some("true")));
    // Anything else truthy: this is a developer switch, not a config schema —
    // failing closed on an unrecognised value would just look broken.
    assert!(verbose_from_env(Some("yes")));
}

/// Records the analytics events a test provokes.
fn event_recorder(env: &TestEnv) -> Arc<Mutex<Vec<crate::CaptureEvent>>> {
    let seen: Arc<Mutex<Vec<crate::CaptureEvent>>> =
        Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    env.state
        .set_event_sink(Arc::new(move |e| sink.lock().unwrap().push(e)));
    seen
}

fn codes(events: &[crate::CaptureEvent]) -> Vec<String> {
    events.iter().map(|e| e.code.clone()).collect()
}

/// Start a capture that ASKS for audio, returning its captureId.
async fn start_capture_expecting_audio(
    env: &TestEnv,
    episode_id: &str,
) -> String {
    let (status, body) = send(
        env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode_id,
                 "title": episode_id,
                 "audio": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    body["captureId"].as_str().unwrap().to_string()
}

async fn send_subtitles(env: &TestEnv, capture_id: &str) {
    let (status, _) = send(
        env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

/// The capture lifecycle reaches analytics, not just the terminal.
///
/// Arming the tap and storing an episode were `eprintln!` and nothing else —
/// stderr, which for anyone who launches Savi by double-clicking it goes
/// nowhere at all. Only WARNINGS had a path to PostHog, so the one question
/// the product most needs answered in aggregate — do captures actually
/// produce episodes? — had no data behind it.
#[tokio::test]
async fn the_capture_lifecycle_reaches_analytics() {
    let env = capture_test_env();
    let seen = event_recorder(&env);

    start_capture_expecting_audio(&env, "netflix:1").await;

    assert!(
        codes(&seen.lock().unwrap()).contains(&"capture_armed".to_string()),
        "arming the tap is the start of the funnel: {:?}",
        codes(&seen.lock().unwrap())
    );
}

/// A session that recorded nothing it was asked to record is the failure this
/// whole thread began with. It is now visible in the terminal; it has to be
/// countable too, or "how often does this happen?" stays unanswerable.
#[tokio::test]
async fn a_capture_that_stored_no_audio_reports_it_to_analytics() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let seen = event_recorder(&env);

    let capture_id = start_capture_expecting_audio(&env, "netflix:2").await;
    send_subtitles(&env, &capture_id).await;
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let events = seen.lock().unwrap();
    let stored = events
        .iter()
        .find(|e| e.code == "capture_stored_subtitles_only")
        .unwrap_or_else(|| {
            panic!("expected a subtitles-only event, got {:?}", codes(&events))
        });
    assert_eq!(
        stored
            .properties
            .get("audioRequested")
            .and_then(|v| v.as_bool()),
        Some(true),
        "and it must say audio was WANTED — that is what makes it a failure \
             rather than a mode"
    );
}

/// The privacy boundary, enforced by a test rather than by review.
///
/// This pipe leaves the device for a third party, and the doctrine is codes and
/// numbers only — never episode titles or anything describing what the learner
/// is studying (hard constraint #2; see packages/ui/src/lib/analytics.ts). The
/// stderr line for the same moment deliberately DOES name the episode, which is
/// exactly why the two must not be the same payload: shipping the log line
/// verbatim is the obvious implementation and the one that leaks.
#[tokio::test]
async fn analytics_events_never_carry_what_the_learner_is_watching() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let seen = event_recorder(&env);

    // A title no property could contain by coincidence.
    let episode = "Sesamstrasse Folge 2718 Zauberwort";
    let capture_id = start_capture_expecting_audio(&env, episode).await;
    send_subtitles(&env, &capture_id).await;
    send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;

    for event in seen.lock().unwrap().iter() {
        let payload = serde_json::to_string(&event.properties).unwrap();
        for leaked in ["Sesamstrasse", "Zauberwort", "2718"] {
            assert!(
                !payload.contains(leaked),
                "event {} leaked library content ({leaked}): {payload}",
                event.code
            );
        }
    }
}

/// Faults printed `CAPTURE FAULT` and popped a dialog, and reached analytics
/// not at all — so the most severe thing that can happen to a capture was the
/// least countable. They carry human text (titles, paths), so what travels is
/// a CODE.
#[tokio::test]
async fn faults_reach_analytics_as_a_code_not_as_their_message() {
    let env = test_env();
    let seen = event_recorder(&env);
    // Faults have two emitters — `report_fault` and the audio engine's own
    // `announce`, which never sees AppState — and the wrapper installed here
    // is where both converge. Raising the event there rather than in
    // `report_fault` is what makes it fire exactly when the USER is told, and
    // inherit the same rate limit: a full disk fails every write, so the
    // unlimited version would be tens of events a second.
    env.state.set_fault_sink(Arc::new(|_| {}));

    env.state.report_fault(crate::CaptureFault {
        code: "disk_full".into(),
        title: "Recording stopped".into(),
        detail: "No space left on /Users/someone/Library/…".into(),
    });

    let events = seen.lock().unwrap();
    let fault = events
        .iter()
        .find(|e| e.code == "capture_fault")
        .expect("faults are countable");
    assert_eq!(
        fault.properties.get("reason").and_then(|v| v.as_str()),
        Some("disk_full")
    );
    let payload = serde_json::to_string(&fault.properties).unwrap();
    assert!(!payload.contains("/Users/"), "never the path: {payload}");
    assert!(
        !payload.contains("No space left"),
        "never the human line: {payload}"
    );
}

/// The tap's failure text is for a person — it names devices, OS versions and
/// Core Audio internals — so what travels to analytics is a bucket. Same shape
/// as the UI's `clipFailureReason`, and for the same reason: `transport` vs
/// `no_index` is the distinction that took four rounds to work out by hand.
#[test]
fn tap_failures_are_classified_rather_than_forwarded() {
    use crate::capture_error_code;

    assert_eq!(
        capture_error_code(
            "Core Audio process taps need macOS 14.4+ (symbols not found)"
        ),
        "unsupported_os"
    );
    assert_eq!(capture_error_code("no tap on this OS"), "unsupported_os");
    assert_eq!(
        capture_error_code("no default output device"),
        "no_output_device"
    );
    assert_eq!(
        capture_error_code("the audio engine did not start within 10s"),
        "timeout"
    );
    assert_eq!(
        capture_error_code("CATapDescription alloc returned nil"),
        "core_audio"
    );
    assert_eq!(
        capture_error_code("the audio engine returned a null mix format"),
        "audio_engine"
    );
    // The bucket that earns its keep by GROWING: an unclassified reason is a
    // prompt to add a bucket, where free text would just be unqueryable.
    assert_eq!(capture_error_code("permission denied"), "other");
}

/// A finish must not depend on the client staying connected.
///
/// Everything that makes a finish REAL — reclaiming the working dir, logging
/// the outcome, the analytics event, the failure marker — used to live after
/// `spawn_blocking(...).await` in the request handler. `spawn_blocking` cannot
/// be cancelled, so when axum dropped the handler the stitch still ran to
/// completion and produced its take.m4a; the bookkeeping simply never
/// happened. The result on disk was a session removed from the manager, a
/// working directory nobody reclaimed, and not one line of output — the exact
/// state a real 45-minute capture was found in, 76 wav files and 106 MB of
/// audio still sitting in `.capture/`.
///
/// The client is an MV3 service worker, which the browser tears down on its
/// own schedule; a condense over dozens of segments outlives it. So this is
/// not a rare race, it is what a long episode does.
#[tokio::test]
async fn a_finish_completes_even_if_the_client_goes_away() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let seen = event_recorder(&env);
    let capture_id =
        start_capture_expecting_audio(&env, "netflix:disconnect").await;
    send_subtitles(&env, &capture_id).await;

    {
        // Poll the request once so the work starts, then DROP it — what axum
        // does to a handler whose client has gone.
        let fut = send(
            &env,
            post_json(
                "/v2/capture/finish",
                serde_json::json!({ "captureId": capture_id }),
            ),
        );
        tokio::pin!(fut);
        // ZERO, not a millisecond: the drop has to land while the blocking
        // task is still queued, which is the whole scenario. A millisecond is
        // enough for a filesystem-only finish to complete, and the test then
        // passes against the very bug it exists to catch.
        let _ = tokio::time::timeout(std::time::Duration::ZERO, &mut fut).await;
    }

    // The finish still has to land. Poll rather than sleep a fixed time.
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if seen
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.code.starts_with("capture_stored"))
        {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "the finish was abandoned when the client went away: {:?}",
            codes(&seen.lock().unwrap())
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    // And the working dir must be reclaimed, or the next watch resumes a
    // session that has already been stored.
    let dir = capture::CaptureManager::global(&env.state.config.library_dir)
        .root()
        .join(&capture_id);
    assert!(
        !dir.exists(),
        "the working directory was left behind: {dir:?}"
    );
}

/// A tap that always declines, for the "asked for audio, got none" tests.
fn dead_tap_factory() -> crate::TapFactory {
    Box::new(|_| {
        struct Dead;
        impl crate::tap::CaptureSource for Dead {
            fn name(&self) -> &'static str {
                "dead"
            }
            fn start(&mut self) -> Result<(), crate::tap::CaptureError> {
                Err(crate::tap::CaptureError::Unavailable(
                    "permission denied".into(),
                ))
            }
            fn stop(&mut self) {}
            fn poll_chunk(&mut self) -> Option<crate::tap::AudioChunk> {
                None
            }
        }
        Box::new(Dead)
    })
}

/// Collect every warning the daemon reports, for assertions.
fn warning_recorder(env: &TestEnv) -> Arc<Mutex<Vec<crate::CaptureWarning>>> {
    let seen: Arc<Mutex<Vec<crate::CaptureWarning>>> =
        Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    env.state
        .set_warn_sink(Arc::new(move |w| sink.lock().unwrap().push(w)));
    seen
}

/// Segment ops on a session that ASKED for audio and has no live tap were
/// accepted as `ok: true, audio: "off"` and dropped on the floor — the branch
/// that reads "no phantom segments in the manifest".
///
/// That is right for a subtitles-only session and wrong for this one: the user
/// asked to record, nothing is recording, and every op vanishes in silence for
/// the rest of the episode. It is how a whole watched episode reached no take
/// at all with the extension still showing "capturing episode", and the only
/// trace on disk was a working dir that finished empty.
#[tokio::test]
async fn ops_dropped_because_the_tap_is_dead_are_reported_not_swallowed() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let warnings = warning_recorder(&env);

    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-ops-dropped",
             "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(
        body["audio"]["state"], "unavailable",
        "precondition: the tap declined"
    );

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id,
                "seq": 1,
                "ops": [{ "op": "segment-start",
                     "segment": { "segmentId": "s0",
                     "mediaTimeMs": 0,
                     "rate": 1.0 } }],
            }),
        ),
    )
    .await;

    assert_eq!(
        status,
        StatusCode::OK,
        "the client must not be failed mid-episode: {body}"
    );
    assert_eq!(body["audio"], "off");
    assert_eq!(
        body["audioRequested"], true,
        "the response has to distinguish 'audio was off' from 'audio was asked \
             for and is off': {body}"
    );
    let codes: Vec<String> = warnings
        .lock()
        .unwrap()
        .iter()
        .map(|w| w.code.clone())
        .collect();
    assert!(
        codes.iter().any(|c| c == "audio_requested_but_off"),
        "a session recording nothing while the user asked it to must say so: \
             {codes:?}"
    );
}

/// ...but only once. playback-state is posted continuously while watching, and
/// `report_warning` is deliberately un-rate-limited (its other callers fire
/// once per finished capture), so warning per op would bury every other
/// diagnostic under one episode's worth of noise.
#[tokio::test]
async fn the_dropped_ops_warning_fires_once_per_session_not_per_op() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let warnings = warning_recorder(&env);

    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-ops-once", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    for seq in 1..=5 {
        let (status, _) = send(
            &env,
            post_json(
                "/v2/capture/playback-state",
                serde_json::json!({
                    "captureId": capture_id,
                    "seq": seq,
                    "ops": [{ "op": "segment-start",
                         "segment": { "segmentId": format!("s{seq}"),
                         "mediaTimeMs": seq * 1000,
                         "rate": 1.0 } }],
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    let count = warnings
        .lock()
        .unwrap()
        .iter()
        .filter(|w| w.code == "audio_requested_but_off")
        .count();
    assert_eq!(count, 1, "five ops, one warning");
}

/// A transcript-only finish has to say WHETHER audio was wanted. Without it the
/// client cannot tell "subtitles-only session, saved as intended" from "you
/// asked me to record and I recorded nothing" — and it called both of them
/// "episode saved".
#[tokio::test]
async fn transcript_only_finish_says_whether_audio_was_asked_for() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-wanted-audio",
             "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({ "captureId": capture_id,
                 "content": "1\n00:00:00,500 --> 00:00:02,000\nhi\n",
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["transcriptOnly"], true);
    assert_eq!(
        body["audioRequested"], true,
        "audio was requested and none arrived — the client must be able to say \
             so: {body}"
    );
}

/// The read side of the capture lifecycle. Without it a client's own record is
/// the only answer available, and the daemon can invalidate that record at any
/// time by sweeping an idle session — which is exactly how the extension came
/// to refuse a new capture because of one finished hours earlier.
///
/// The manager is process-global and shared with every other test in this file,
/// so assert only on THIS episode's presence, never on the size of the list.
#[tokio::test]
async fn capture_state_reports_open_sessions_and_forgets_finished_ones() {
    let env = capture_test_env();
    let episode = "cap-state-probe";

    let has_episode = |body: &serde_json::Value| -> bool {
        body["active"]
            .as_array()
            .expect("active must always be an array")
            .iter()
            .any(|s| s["episodeId"] == episode)
    };

    // Nothing started yet — the endpoint answers, and answers "not this one".
    let (status, body) = send(&env, get("/v2/capture/state")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!has_episode(&body), "episode present before start: {body}");

    let (status, started) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = started["captureId"].as_str().unwrap().to_string();

    // Open: reported, and carrying the id the extension would need to
    // reconcile.
    let (_, body) = send(&env, get("/v2/capture/state")).await;
    assert!(has_episode(&body), "episode missing while open: {body}");
    let entry = body["active"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["episodeId"] == episode)
        .unwrap()
        .clone();
    assert_eq!(entry["captureId"], capture_id);

    // Finishing drops it. This is the transition the extension could not see:
    // its own record said "capturing" from here on, forever.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert!(
        status.is_success() || status.is_client_error(),
        "unexpected finish status {status}"
    );

    let (_, body) = send(&env, get("/v2/capture/state")).await;
    assert!(
        !has_episode(&body),
        "episode still reported after finish: {body}"
    );
}

/// The sweep is the case that actually bit: nobody called finish, the daemon
/// decided on its own, and every client still believed the capture was live.
#[tokio::test]
async fn capture_state_stops_reporting_a_session_the_daemon_swept() {
    let env = capture_test_env();
    let episode = "cap-state-swept";

    let (_, started) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode }),
        ),
    )
    .await;
    let capture_id = started["captureId"].as_str().unwrap().to_string();

    let manager =
        crate::capture::CaptureManager::global(&env.state.config.library_dir);
    assert!(manager.is_active(&capture_id));

    // Age only this session, then reap with a real threshold — a zero threshold
    // would reap other tests' live sessions out from under them.
    manager
        .backdate_activity(&capture_id, std::time::Duration::from_secs(3600));
    let idle = manager.idle_ids(std::time::Duration::from_secs(600));
    assert!(
        idle.contains(&capture_id),
        "own session not reported idle: {idle:?}"
    );
    let _ = manager.take(&capture_id);

    let (_, body) = send(&env, get("/v2/capture/state")).await;
    let still_there = body["active"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["episodeId"] == episode);
    assert!(
        !still_there,
        "swept session still reported as active: {body}"
    );
}

#[tokio::test]
async fn capture_start_reports_audio_states() {
    let env = capture_test_env();

    // Pre-SV-18 extension (no `audio` field) → legacy: tap NOT started.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-legacy" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["audio"]["state"], "legacy");

    // audio: false → disabled.
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-off", "audio": false }),
        ),
    )
    .await;
    assert_eq!(body["audio"]["state"], "disabled");

    // audio: true with a working source → recording.
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-on",
                 "audio": true,
                 "browser": "chrome" }),
        ),
    )
    .await;
    assert_eq!(body["audio"]["state"], "recording", "body: {body}");

    // Pause an in-flight request immediately after its status check.
    let first = body["captureId"].as_str().unwrap().to_owned();
    assert!(env.state.audio_engine.status(&first).0);

    // A second EXPLICIT start TAKES the tap. There is one tap, so something has
    // to lose, and `capture/start` is a person opening something to watch —
    // the strongest statement of intent the daemon gets.
    //
    // This used to assert "unavailable", and that was the bug: after a daemon
    // restart the incumbent is typically a session restored from disk whose
    // extension is still sending ops, so a freshly-opened Netflix page was
    // refused in favour of a tab nobody was looking at. Losing the tap costs
    // the displaced session nothing — preemption closes its open segment and
    // banks the audio.
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-second",
                 "audio": true }),
        ),
    )
    .await;
    assert_eq!(body["audio"]["state"], "recording", "body: {body}");
    let second = body["captureId"].as_str().expect("captureId").to_string();
    assert_eq!(
        env.state.audio_engine.live_capture_id().as_deref(),
        Some(second.as_str()),
        "the newest explicit start is the one holding the tap",
    );

    // Resume after takeover. There is no sequence cursor for the old
    // capture. A stale response would send clients into counter recovery.
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let batch = PlaybackStateBody {
        capture_id: first,
        playback_generation: None,
        seq: 1,
        ops: Vec::new(),
    };
    let reply = dispatch_playback(&env.state, manager, &batch).unwrap().0;
    assert_eq!(reply["staleSeq"], false, "{reply}");
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["audio"], "off");
    assert_eq!(reply["audioRequested"], true);
    assert!(reply.get("lastSeq").is_none());
    assert!(env.state.audio_engine.status(&second).0);
}

#[tokio::test]
async fn capture_start_reports_unavailable_when_the_tap_cannot_start() {
    let env = capture_test_env_with_factory(Box::new(|_| {
        struct Dead;
        impl crate::tap::CaptureSource for Dead {
            fn name(&self) -> &'static str {
                "dead"
            }
            fn start(&mut self) -> Result<(), crate::tap::CaptureError> {
                // Stands for every way a platform can decline: macOS < 14.4,
                // Windows < build 20348, permission denied, no adapter at all.
                Err(crate::tap::CaptureError::Unavailable(
                    "this OS is too old".into(),
                ))
            }
            fn stop(&mut self) {}
            fn poll_chunk(&mut self) -> Option<crate::tap::AudioChunk> {
                None
            }
        }
        Box::new(Dead)
    }));

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-dead", "audio": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "session still starts");
    assert_eq!(body["audio"]["state"], "unavailable");
    assert!(body["audio"]["reason"]
        .as_str()
        .unwrap()
        .contains("this OS is too old"));

    let id = body["captureId"].as_str().unwrap();
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    assert!(manager.is_active(id));
    assert!(env.state.audio_engine.live_capture_id().is_none());
    let (status, reply) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": id, "seq": 1,
                "ops": [{"op": "segment-start",
                    "segment": {"segmentId": "s0", "mediaTimeMs": 0,
                        "rate": 1.0}}]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply["audioRequested"], true);
    assert_eq!(reply["audio"], "off");
    assert_eq!(reply["staleSeq"], false);
    assert!(reply.get("lastSeq").is_none());
    let manifest = manager.root().join(id).join("manifest.json");
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest).unwrap()).unwrap();
    assert!(saved["segments"].as_array().unwrap().is_empty());

    // A failed re-arm must still allow a subtitles-only finish.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": id, "format": "srt",
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola\n"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, finished) = send(
        &env,
        post_json("/v2/capture/finish", serde_json::json!({"captureId": id})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{finished}");
    assert_eq!(finished["transcriptOnly"], true);
    assert_eq!(finished["totalLines"], 1);
    assert!(!manager.is_active(id));
}

#[tokio::test]
async fn capture_finish_waits_for_tap_startup() {
    use std::sync::mpsc;
    use std::time::Duration;

    // Pause the route between session registration and tap activation.
    let (entered, ready) = mpsc::channel();
    let (attempt, attempting) = mpsc::channel();
    let attempting = Mutex::new(attempting);
    let env = capture_test_env_with_factory(Box::new(move |_| {
        entered.send(()).unwrap();
        attempting
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(10))
            .unwrap();
        // Probe the actual lock. A delayed finisher cannot fake success.
        assert!(capture::lifecycle_lock("cap-start-finish-race")
            .try_lock()
            .is_err());
        Box::new(crate::tap::FakeCaptureSource::new(3))
    }));
    let state = env.state.clone();
    let id = "cap-start-finish-race";
    let finisher = std::thread::spawn(move || {
        ready.recv_timeout(Duration::from_secs(10)).unwrap();
        attempt.send(()).unwrap();
        claim_capture(&state, id, capture::FinishRequest::Client(None))
            .unwrap()
            .is_some()
    });
    let (_, reply) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": id, "audio": true }),
        ),
    )
    .await;
    assert_eq!(reply["audio"]["state"], "recording");
    assert!(finisher.join().unwrap());
    assert!(
        !capture::CaptureManager::global(&env.state.config.library_dir)
            .is_active(id)
    );
    assert!(!env.state.audio_engine.status(id).0);
}

#[tokio::test]
async fn capture_finish_allows_unrelated_subtitles_during_recorder_close() {
    use std::time::Duration;

    let env = capture_test_env();
    let id = "cap-finish-slow-close";
    let other = "cap-finish-unrelated";
    let start = |episode_id: &str| {
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode_id, "audio": false }),
        )
    };
    let subtitles = |capture_id: &str| {
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id, "format": "srt",
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola\n"
            }),
        )
    };
    assert_eq!(send(&env, start(id)).await.0, StatusCode::OK);
    assert_eq!(send(&env, start(other)).await.0, StatusCode::OK);
    assert_eq!(send(&env, subtitles(id)).await.0, StatusCode::OK);

    let (entered, closing) = tokio::sync::oneshot::channel();
    let entered = Mutex::new(Some(entered));
    let (resume, paused) = std::sync::mpsc::channel();
    let paused = Mutex::new(paused);
    let on_close = Arc::new(move |_: &str, _: u64| {
        entered.lock().unwrap().take().unwrap().send(()).unwrap();
        paused
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
    });
    env.state
        .audio_engine
        .start(
            id,
            Box::new(capture_audio::tests::EndlessSource { running: false }),
            on_close,
        )
        .unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let path = scratch.path().join("segment.wav");
    assert!(
        env.state
            .audio_engine
            .apply_ops(
                id,
                1,
                [capture_audio::EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: path.clone()
                }],
            )
            .applied
    );
    wait_for_capture_audio(&path).await;

    let finish = post_capture_finish(
        State(env.state.clone()),
        Json(CaptureFinishBody {
            capture_id: id.into(),
            playback_generation: None,
        }),
    );
    let finish = tokio::spawn(finish);
    tokio::time::timeout(Duration::from_secs(2), closing)
        .await
        .unwrap()
        .unwrap();

    let restart = send(&env, start(id));
    tokio::pin!(restart);
    let same_id_waited =
        tokio::time::timeout(Duration::from_millis(50), &mut restart)
            .await
            .is_err();
    let other_subtitles = tokio::time::timeout(
        Duration::from_secs(2),
        send(&env, subtitles(other)),
    )
    .await;
    resume.send(()).unwrap();
    assert!(same_id_waited);
    assert_eq!(other_subtitles.unwrap().0, StatusCode::OK);
    assert_eq!(finish.await.unwrap().unwrap().0["transcriptOnly"], true);
    assert_eq!(restart.await.0, StatusCode::OK);
}

#[tokio::test]
async fn playback_state_resume_survives_idle_claim_and_stale_start() {
    use std::time::{Duration, Instant};
    let env = capture_test_env_with_factory(Box::new(|_| {
        Box::new(capture_audio::tests::EndlessSource { running: false })
    }));
    let start =
        serde_json::json!({ "episodeId": "cap-idle-recovery", "audio": true });
    let (_, body) =
        send(&env, post_json("/v2/capture/start", start.clone())).await;
    let id = body["captureId"].as_str().unwrap();
    let route = "/v2/capture/playback-state";
    let (_, initial) = send(
        &env,
        post_json(
            route,
            serde_json::json!({
                "captureId": id, "seq": 50, "ops": []
            }),
        ),
    )
    .await;
    assert_eq!(initial["ok"], true);

    // Pause the sweep after enumeration, as if finishing another episode.
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let limit = Duration::from_secs(10);
    manager.backdate_activity(id, limit * 2);
    let candidate = manager
        .idle_ids(limit)
        .into_iter()
        .find(|s| s == id)
        .unwrap();
    let (_, resumed) = send(&env, post_json("/v2/capture/start", start)).await;
    assert_eq!(resumed["captureId"], id);
    let batch = |seq: u64, ms: i64, rate: f32| {
        serde_json::json!({
            "captureId": id, "seq": seq,
            "ops": [{"op": "segment-start", "segment": {
                "segmentId": "s0", "mediaTimeMs": ms, "rate": rate
            }}]
        })
    };
    let (_, stale) = send(&env, post_json(route, batch(1, 10000, 1.0))).await;
    assert_eq!(stale["lastSeq"], 50);
    assert_eq!(stale["staleSeq"], true);
    assert!(claim_capture(
        &env.state,
        &candidate,
        capture::FinishRequest::Idle(limit)
    )
    .unwrap()
    .is_none());
    assert!(manager.is_active(id));
    assert!(env.state.audio_engine.status(id).0);

    let path = manager.root().join(id).join("manifest.json");
    let manifest = || -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap()
    };
    assert!(manifest()["segments"].as_array().unwrap().is_empty());
    let (_, accepted) =
        send(&env, post_json(route, batch(51, 60000, 1.5))).await;
    assert_eq!(accepted["ok"], true);
    let saved = manifest();
    let segment = &saved["segments"][0];
    assert_eq!(segment["mediaTimeMs"], 60000);
    assert_eq!(segment["rate"], 1.5);
    let wav = path.with_file_name(segment["file"].as_str().unwrap());
    let until = Instant::now() + Duration::from_secs(15);
    while std::fs::metadata(&wav).unwrap().len() <= 44 {
        assert!(Instant::now() < until, "no recovered audio");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (session, _permit) =
        claim_capture(&env.state, id, capture::FinishRequest::Client(None))
            .unwrap()
            .unwrap();
    let data = std::fs::read(wav).unwrap();
    assert_eq!(session.segments[0].bytes, data.len() as u64);
    let payload = u32::from_le_bytes(data[40..44].try_into().unwrap());
    assert_eq!(payload as usize, data.len() - 44, "WAV must be finalized");
}

#[tokio::test]
async fn playback_state_registers_wav_segments_and_guards_seq() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-playback", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(body["audio"]["state"], "recording");

    let ops = serde_json::json!({
        "captureId": capture_id,
        "seq": 1,
        "ops": [
            {"op": "segment-start",
                 "segment": {"segmentId": "s0",
                 "mediaTimeMs": 100,
                 "rate": 1.5}},
            {"op": "segment-end"}
        ]
    });
    let (status, body) =
        send(&env, post_json("/v2/capture/playback-state", ops.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true, "body: {body}");
    assert_eq!(body["audio"], "recording");

    // The segment landed in the session manifest as a wav file with its
    // media-time/rate stamps. (The manager root is process-global — resolve
    // through it, not this env's library dir.)
    let manifest_path =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id)
            .join("manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&manifest_path).unwrap())
            .unwrap();
    let segments = manifest["segments"].as_array().unwrap();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0]["segmentId"], "s0");
    assert_eq!(segments[0]["file"], "s0.wav");
    assert_eq!(segments[0]["mediaTimeMs"], 100);
    assert_eq!(segments[0]["rate"], 1.5);
    // ...and the file it names exists from this moment — a restart that
    // reloads this manifest can never find a ghost. (The fake tap yields no
    // audio, so it stays the empty placeholder `begin_local_segment` created.)
    assert!(
        manifest_path.with_file_name("s0.wav").exists(),
        "manifest names s0.wav but it is not on disk — the restart-ghost bug"
    );

    // A replayed (same-seq) batch is dropped whole.
    let (_, body) =
        send(&env, post_json("/v2/capture/playback-state", ops)).await;
    assert_eq!(body["ok"], false);
    assert_eq!(body["staleSeq"], true);
    assert_eq!(
        body["lastSeq"], 1,
        "stale replies expose the accepted cursor"
    );
    // Even a dropped batch reports reality: the ops above ended the segment.
    assert!(body["openSegment"].is_null(), "body: {body}");

    let (_, resumed) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-playback", "audio": true }),
        ),
    )
    .await;
    assert_eq!(resumed["captureId"], capture_id);
    let (_, stale) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": capture_id, "seq": 1, "ops": [] }),
        ),
    )
    .await;
    assert_eq!(stale["staleSeq"], true);
    assert_eq!(stale["lastSeq"], 1);
    let next = stale["lastSeq"].as_u64().unwrap() + 1;
    let (_, recovered) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id, "seq": next, "ops": []
            }),
        ),
    )
    .await;
    assert_eq!(recovered["ok"], true);
    assert_eq!(recovered["lastSeq"], next);

    // Unknown capture → 200 with sessionGone: the extension's cue to drop
    // stale bookkeeping and restart (the session may have been auto-finished
    // by the orphan sweep behind its back).
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": "nope", "seq": 1, "ops": [] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], false);
    assert_eq!(body["sessionGone"], true);
}

/// The response names the segment actually being recorded.
///
/// The client re-asserts its open segment every 5 s, and until this field
/// existed it had no way to learn that the recorder had closed that segment
/// underneath it (liveness timeout, or a refused re-open). It went on asserting
/// a dead segment, and nothing was recorded again until its next pause or
/// seek — potentially many minutes of watching later. Seeing a mismatch, the
/// client now cuts a fresh segment at the live playhead.
#[tokio::test]
async fn playback_state_reports_which_segment_is_open() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-open-seg", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let batch = |seq: u64, ops: serde_json::Value| {
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": capture_id,
                 "seq": seq,
                 "ops": ops }),
        )
    };

    let (_, body) = send(
        &env,
        batch(
            1,
            serde_json::json!([
                {"op": "segment-start",
                     "segment": {"segmentId": "s0",
                     "mediaTimeMs": 0,
                     "rate": 1.0}}
            ]),
        ),
    )
    .await;
    assert_eq!(body["audio"], "recording");
    // The engine consumes commands on its own thread, so the field can lag the
    // batch that opened the segment by a poll. A keepalive — which is the only
    // thing the client acts on — always sees a settled answer.
    let opened =
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            for seq in 2.. {
                let (_, body) =
                    send(&env, batch(seq, serde_json::json!([]))).await;
                if body["openSegment"] == "s0" {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        })
        .await
        .unwrap_or(false);
    assert!(opened, "the open segment should be reported as s0");

    // Ending it clears the field — the signal the client acts on.
    let (_, body) = send(
        &env,
        batch(1000, serde_json::json!([{"op": "segment-end"}])),
    )
    .await;
    assert_eq!(body["ok"], true, "body: {body}");
    let cleared =
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            for seq in 1001.. {
                let (_, body) =
                    send(&env, batch(seq, serde_json::json!([]))).await;
                if body["openSegment"].is_null() {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        })
        .await
        .unwrap_or(false);
    assert!(
        cleared,
        "a closed segment must not still be reported as open"
    );
}

/// After a resume, segments are namespaced apart — but the client is still
/// answered in ITS numbering.
///
/// The extension renumbers from `s0` on every `capture/start`, so a re-entered
/// episode's `s0` used to land on the previous run's segment: same wav, and the
/// previous run's media time. A real 47-minute episode came out with 11 minutes
/// of the second sitting filed under the first sitting's timestamps, and a
/// 15-minute hole where that audio belonged.
///
/// The reply must NOT leak the namespaced key. The client compares
/// `openSegment` against its own `segmentId`; answering `g1-s0` to a client
/// that said `s0` is a permanent mismatch, so it would re-anchor every few
/// seconds and shred the capture into fragments.
#[tokio::test]
async fn a_resumed_capture_namespaces_segments_but_answers_in_client_ids() {
    let env = capture_test_env();
    let start = || {
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:resume-seg",
                 "audio": true }),
        )
    };
    let (_, body) = send(&env, start()).await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let seg = |seq: u64, media: i64| {
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id,
                "seq": seq,
                "ops": [{"op": "segment-start",
                     "segment": {"segmentId": "s0",
                     "mediaTimeMs": media,
                     "rate": 1.0}}]
            }),
        )
    };

    // First sitting: the opening of the episode.
    let (status, body) = send(&env, seg(1, 0)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    // The user backs out and comes straight back in: same episode, so the same
    // captureId resumes — and the extension's numbering has restarted at s0.
    let (_, body) = send(&env, start()).await;
    assert_eq!(body["captureId"], capture_id.as_str());
    let (status, body) = send(&env, seg(2, 1_122_000)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let manifest_path =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id)
            .join("manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&manifest_path).unwrap())
            .unwrap();
    let segments = manifest["segments"].as_array().unwrap();
    assert_eq!(
        segments.len(),
        2,
        "the resumed run gets its own segment: {manifest}"
    );
    assert_eq!(segments[0]["mediaTimeMs"], 0);
    assert_eq!(
        segments[1]["mediaTimeMs"], 1_122_000,
        "not the first run's time"
    );
    assert_ne!(segments[0]["file"], segments[1]["file"], "and its own wav");

    // The reply speaks the client's language.
    let settled =
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            for s in 3.. {
                let (_, body) = send(&env, seg(s, 1_122_000)).await;
                if body["openSegment"] == "s0" {
                    return true;
                }
                if body["openSegment"].is_string() {
                    panic!("leaked the namespaced key to the client: {body}");
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        })
        .await
        .unwrap_or(false);
    assert!(
        settled,
        "the open segment must be reported as the client's `s0`"
    );
}

#[tokio::test]
async fn playback_state_rejects_delayed_batches_after_same_id_start() {
    let env = capture_test_env();
    let start = || {
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "cap-playback-generation",
                "audio": true,
                "requirePlaybackGeneration": true
            }),
        )
    };
    let (_, first) = send(&env, start()).await;
    let capture_id = first["captureId"].as_str().unwrap();
    let first_gen = first["playbackGeneration"].as_str().unwrap();
    let batch = |generation: Option<&str>, seq, time, rate| {
        let mut body = serde_json::json!({
            "captureId": capture_id, "seq": seq,
            "ops": [{"op": "segment-start", "segment": {
                "segmentId": "s0", "mediaTimeMs": time, "rate": rate
            }}]
        });
        if let Some(generation) = generation {
            body["playbackGeneration"] = serde_json::json!(generation);
        }
        post_json("/v2/capture/playback-state", body)
    };
    let delayed = batch(Some(first_gen), 500, 1000, 1.0);
    let (_, second) = send(&env, start()).await;
    let new_gen = second["playbackGeneration"].as_str().unwrap();
    assert_eq!(second["captureId"], capture_id);
    assert_ne!(new_gen, first_gen);

    for request in [delayed, batch(None, 501, 2000, 1.0)] {
        let (status, reply) = send(&env, request).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            reply,
            serde_json::json!({
                "ok": false, "staleGeneration": true, "staleSeq": false
            })
        );
    }
    let (status, reply) =
        send(&env, batch(Some(new_gen), 1, 12000, 1.25)).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["lastSeq"], 1);

    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let raw = std::fs::read_to_string(
        manager.root().join(capture_id).join("manifest.json"),
    )
    .unwrap();
    let manifest: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(manifest["playbackGeneration"], new_gen);
    let segments = manifest["segments"].as_array().unwrap();
    assert_eq!(segments.len(), 1, "{manifest}");
    assert_eq!(segments[0]["mediaTimeMs"], 12000, "{manifest}");
    assert_eq!(segments[0]["rate"], 1.25, "{manifest}");
    let (_, legacy) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "cap-playback-generation", "audio": true
            }),
        ),
    )
    .await;
    assert!(legacy.get("playbackGeneration").is_none());
    let (_, stale) = send(&env, batch(Some(new_gen), 1000, 0, 1.0)).await;
    assert_eq!(stale["staleGeneration"], true);
    let (_, untagged) = send(&env, batch(None, 2, 15000, 1.0)).await;
    assert_eq!(untagged["ok"], true);
    assert_eq!(untagged["lastSeq"], 2);
    env.state.audio_engine.stop(capture_id);
}

#[tokio::test]
async fn capture_stale_finish_and_subtitles_cannot_mutate_new_generation() {
    let env = capture_test_env();
    let id = "cap-finish-generation";
    let start = |tagged| {
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": id, "audio": true,
                "requirePlaybackGeneration": tagged
            }),
        )
    };
    let request = |route, generation: Option<&str>, text| {
        let mut body = serde_json::json!({ "captureId": id, "format": "srt",
            "content": format!("1\n00:00:01,000 --> 00:00:02,000\n{text}\n")
        });
        if let Some(generation) = generation {
            body["playbackGeneration"] = serde_json::json!(generation);
        }
        post_json(route, body)
    };
    let finish = "/v2/capture/finish";
    let subtitles = "/v2/capture/subtitles";
    let (_, first) = send(&env, start(true)).await;
    let (_, second) = send(&env, start(true)).await;
    let old = first["playbackGeneration"].as_str().unwrap();
    let current = second["playbackGeneration"].as_str().unwrap();
    assert_ne!(old, current);
    assert_eq!(
        send(&env, request(subtitles, Some(current), "current"))
            .await
            .0,
        StatusCode::OK
    );
    for stale in [Some(old), None] {
        for route in [finish, subtitles] {
            assert_eq!(
                send(&env, request(route, stale, "stale")).await.0,
                StatusCode::CONFLICT
            );
        }
    }
    assert!(env.state.audio_engine.status(id).0);
    let (status, reply) = send(&env, request(finish, Some(current), "")).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["transcriptOnly"], true);
    let transcript = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join(id)
        .join("subtitles.srt");
    assert!(std::fs::read_to_string(transcript)
        .unwrap()
        .contains("current"));

    let (_, legacy) = send(&env, start(false)).await;
    assert!(legacy.get("playbackGeneration").is_none());
    for route in [finish, subtitles] {
        assert_eq!(
            send(&env, request(route, Some(current), "stale")).await.0,
            StatusCode::CONFLICT
        );
    }
    assert_eq!(
        send(&env, request(subtitles, None, "legacy")).await.0,
        StatusCode::OK
    );
    assert_eq!(
        send(&env, request(finish, None, "")).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn playback_state_is_a_noop_when_audio_is_off() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-playback-off",
                 "audio": false }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id,
                "seq": 1,
                "ops": [{"op": "segment-start",
                     "segment": {"segmentId": "s0",
                     "mediaTimeMs": 0,
                     "rate": 1.0}}]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);
    assert_eq!(body["audio"], "off");

    // No phantom segments were registered.
    let manifest_path =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id)
            .join("manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&manifest_path).unwrap())
            .unwrap();
    assert_eq!(manifest["segments"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn capture_playback_state_reloads_banked_audio_after_restart() {
    let make_env = || {
        capture_test_env_with_factory(Box::new(|_| {
            Box::new(crate::capture_audio::tests::EndlessSource {
                running: false,
            })
        }))
    };
    let library = tempfile::tempdir().unwrap();
    let original = Arc::new(capture::CaptureManager::new(library.path()));
    let before = make_env();
    let start = |episode_id: &str| {
        serde_json::from_value(serde_json::json!({
            "episodeId": episode_id, "audio": true
        }))
        .unwrap()
    };
    let reply =
        start_capture(&before.state, &original, start("cap-restart"), None)
            .unwrap()
            .0;
    let capture_id = reply["captureId"].as_str().unwrap();
    assert_eq!(reply["audio"]["state"], "recording");
    let batch = |seq, ops| PlaybackStateBody {
        capture_id: capture_id.to_owned(),
        playback_generation: None,
        seq,
        ops,
    };
    let segment =
        |id: &str, media_time_ms| capture_audio::WireSegmentOp::Start {
            segment: capture_audio::WireSegmentMeta {
                segment_id: id.into(),
                media_time_ms,
                rate: 1.0,
            },
        };
    let dir = original.root().join(capture_id);
    let reply = apply_playback_state(
        &before.state,
        &original,
        batch(1, vec![segment("s0", 0)]),
        capture::CaptureWriter::Offline,
    )
    .unwrap()
    .0;
    assert_eq!(reply["ok"], true);
    wait_for_capture_audio(&dir.join("s0.wav")).await;
    before.state.audio_engine.stop(capture_id);
    let banked = std::fs::read(dir.join("s0.wav")).unwrap();
    drop(original);
    drop(before);

    // Exercise disk reload as well as replacing the engine.
    let reloaded = Arc::new(capture::CaptureManager::new(library.path()));
    reloaded.reload().unwrap();
    assert!(reloaded.is_active(capture_id));
    let after = make_env();
    for (seq, replay_id, fresh_id) in [(1, "s0", "s1"), (4, "s1", "s2")] {
        let replay_path = dir.join(format!("{replay_id}.wav"));
        let replay_bytes = std::fs::read(&replay_path).unwrap();
        assert!(replay_bytes.len() as u64 > capture_audio::WAV_HEADER_BYTES);
        let reply = apply_playback_state(
            &after.state,
            &reloaded,
            batch(seq, vec![segment(replay_id, 0)]),
            capture::CaptureWriter::Offline,
        )
        .unwrap()
        .0;
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["audio"], "recording");
        after.state.audio_engine.wait_for_commands(capture_id);
        let status = apply_playback_state(
            &after.state,
            &reloaded,
            batch(seq + 1, vec![]),
            capture::CaptureWriter::Offline,
        )
        .unwrap()
        .0;
        assert_eq!(status.get("openSegment"), Some(&serde_json::Value::Null));
        assert_eq!(std::fs::read(&replay_path).unwrap(), replay_bytes);

        // The legacy client contract cuts a fresh segment at the live playhead
        // when a keepalive reports a different openSegment.
        let reply = apply_playback_state(
            &after.state,
            &reloaded,
            batch(seq + 2, vec![segment(fresh_id, 9000)]),
            capture::CaptureWriter::Offline,
        )
        .unwrap()
        .0;
        assert_eq!(reply["ok"], true);
        wait_for_capture_audio(&dir.join(format!("{fresh_id}.wav"))).await;

        let other = start_capture(
            &after.state,
            &reloaded,
            start("cap-restart-takeover"),
            None,
        )
        .unwrap()
        .0;
        assert_eq!(other["audio"]["state"], "recording");
        after
            .state
            .audio_engine
            .stop(other["captureId"].as_str().unwrap());
        assert_eq!(std::fs::read(&replay_path).unwrap(), replay_bytes);
        assert_eq!(std::fs::read(dir.join("s0.wav")).unwrap(), banked);
    }
}

async fn wait_for_capture_audio(path: &std::path::Path) {
    use std::time::Duration;

    tokio::time::timeout(Duration::from_secs(5), async {
        while !path
            .metadata()
            .is_ok_and(|meta| meta.len() > capture_audio::WAV_HEADER_BYTES)
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("capture did not write audio");
}

#[tokio::test]
async fn capture_older_finish_cannot_replace_a_newer_published_transcript() {
    let env = capture_test_env();
    let id = "cap-overlapping-transcript";
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let start = || {
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": id, "audio": false }),
        )
    };
    let subs = |text| {
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": id,
                "format": "srt",
                "content": format!("1\n00:00:01,000 --> 00:00:02,000\n{text}\n")
            }),
        )
    };
    assert_eq!(send(&env, start()).await.0, StatusCode::OK);
    assert_eq!(send(&env, subs("older")).await.0, StatusCode::OK);
    let (old, permit) =
        claim_capture(&env.state, id, capture::FinishRequest::Client(None))
            .unwrap()
            .unwrap();
    let generation = old.segment_generation;

    // Hold the older finish between claim and publication until the newer
    // route has returned and released its own permit.
    assert_eq!(send(&env, start()).await.0, StatusCode::OK);
    assert_eq!(send(&env, subs("newer")).await.0, StatusCode::OK);
    let (status, body) = send(
        &env,
        post_json("/v2/capture/finish", serde_json::json!({ "captureId": id })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["transcriptOnly"], true);
    let dir = manager.root().join(id);
    assert!(dir.exists(), "the older finish still holds its permit");

    let transcript = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join(id)
        .join("subtitles.srt");
    let published = std::fs::read_to_string(&transcript).unwrap();
    assert!(published.contains("newer"));
    let old_reply = finish_claimed_capture(&env.state, manager, old)
        .await
        .unwrap();
    assert_eq!(old_reply["transcriptOnly"], true);
    capture::complete_finish(manager, id, permit, Some(generation));
    assert_eq!(std::fs::read_to_string(transcript).unwrap(), published);
    assert!(
        !dir.exists(),
        "the final permit release reclaims the working dir"
    );
}

#[tokio::test]
async fn finish_with_subtitles_but_no_audio_is_transcript_only() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-transcript-only",
                 "audio": false }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola \
                     mundo\n\n2\n00:00:03,000 --> 00:00:04,000\nadiós\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["transcriptOnly"], true);
    assert_eq!(body["totalLines"], 2);

    // The track landed where the episode-gist reads it, and the working dir
    // is gone (like a normal finish).
    let transcript = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join(&capture_id)
        .join("subtitles.srt");
    assert!(transcript.exists());
    let session_dir =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id);
    assert!(!session_dir.exists(), "working dir must be cleaned up");

    // Finishing twice stays a clean 404.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn capture_finish_without_subtitles_is_a_clear_400() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-nosubs" }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/v2/capture/chunk?captureId={capture_id}\
             &segmentId=s0&mediaTimeMs=0&rate=1"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::from(vec![0u8; 16]))
        .unwrap();
    let (status, _) = send(&env, req).await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["error"].as_str().unwrap().contains("subtitles"),
        "body: {body}"
    );
}

#[tokio::test]
async fn capture_start_twice_returns_same_capture_id_and_resumes() {
    // Route-level resume contract: the captureId is `safe(episodeId)`, so two
    // `capture/start` calls for the same episode return the SAME id (and the
    // second resumes the existing session rather than minting a new one). The
    // segment-accumulation half of resume is proven against a dedicated root
    // in capture.rs's `start_twice_with_same_episode_resumes_and_accumulates_
    // segments` (the global-manager OnceLock makes filesystem assertions here
    // shared-state-dependent, so we keep this test to the deterministic id
    // contract).
    let env = capture_test_env();

    let start = |show: &str| {
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "netflix:resume-me",
                "show": show,
                "title": "Half Watched",
                "lang": "xx"
            }),
        )
    };

    let (status, body) = send(&env, start("Resume Show")).await;
    assert_eq!(status, StatusCode::OK);
    let first = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(first, "netflix_resume-me", "captureId = safe(episodeId)");

    // Re-starting the SAME episode returns the SAME captureId (resume), not a
    // fresh random session — this is what makes "watch half today, half
    // tomorrow" land in one working dir.
    let (status, body) = send(&env, start("Resume Show")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["captureId"].as_str().unwrap(),
        first,
        "same episode → same captureId"
    );
}

/// Run one full capture cycle (start → one tone segment → subtitles → finish)
/// for `episode_id`, returning the finish response body. Re-using the same
/// `episode_id` appends another take to the same episode store.
async fn capture_take(
    env: &TestEnv,
    episode_id: &str,
    show: &str,
    show_id: Option<&str>,
    title: &str,
    seg_media_ms: i64,
    tone_secs: u32,
    subtitles: &str,
) -> serde_json::Value {
    let (status, body) = send(
        env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": episode_id, "show": show, "showId": show_id,
                "title": title, "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let work = tempfile::tempdir().unwrap();
    let wav = work.path().join("seg.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args([
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency=440:duration={tone_secs}"),
            "-y",
        ])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/v2/capture/chunk?captureId={capture_id}&segmentId=s0\
             &mediaTimeMs={seg_media_ms}&rate=1"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "audio/wav")
        .body(Body::from(std::fs::read(&wav).unwrap()))
        .unwrap();
    let (status, _) = send(env, req).await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = send(
        env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({ "captureId": capture_id,
                 "content": subtitles,
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "finish body: {body}");
    body
}

fn delete_req(uri: &str) -> Request<Body> {
    Request::builder()
        .method("DELETE")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn takes_accumulate_across_captures_and_dashboard_edits_rebuild() {
    if !ffmpeg_available() {
        eprintln!("skipping takes test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    // Percent-encoded deliverable id ("Takes Show/Multi") for the takes routes.
    let id = "Takes%20Show%2FMulti";

    // First watch: media 0..2s, one line ("uno") inside it.
    let b1 = capture_take(
        &env,
        "netflix:takes-ep",
        "Takes Show",
        None,
        "Multi",
        0,
        2,
        "1\n00:00:00,500 --> 00:00:01,500\nuno\n",
    )
    .await;
    assert_eq!(b1["episodeId"], "Takes Show/Multi");

    let find_ep = |listing: &serde_json::Value| -> serde_json::Value {
        listing["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "Takes Show/Multi")
            .unwrap()
            .clone()
    };
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    assert_eq!(find_ep(&listing)["takeCount"], 1, "one capture → one take");

    // Second watch of the SAME episode: media 1..3s (overlaps 1..2s) + a new
    // line ("dos") at 2.6..3.0s that only the second take's audio covers.
    let subs2 = "1\n00:00:00,500 --> 00:00:01,500\nuno\n\n2\n00:00:02,600 --> \
         00:00:03,000\ndos\n";
    let b2 = capture_take(
        &env,
        "netflix:takes-ep",
        "Takes Show",
        None,
        "Multi",
        1000,
        2,
        subs2,
    )
    .await;
    assert_eq!(
        b2["episodeId"], "Takes Show/Multi",
        "same episode → same deliverable"
    );
    assert_eq!(b2["totalLines"], 2, "union 0..3s keeps both lines");

    let (_, listing) = send(&env, get("/v2/episodes")).await;
    assert_eq!(
        find_ep(&listing)["takeCount"],
        2,
        "re-watch appended a second take"
    );

    // List takes: two, in priority order, with their covered ranges.
    let (status, takes) =
        send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(status, StatusCode::OK, "takes body: {takes}");
    assert_eq!(takes["libraryId"], "Takes Show/Multi");
    let max_ms = takes["episodeMaxMs"].as_i64().unwrap();
    assert!((2900..=3100).contains(&max_ms), "episodeMaxMs was {max_ms}");
    let arr = takes["takes"].as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["takeId"], "take-0001");
    assert_eq!(arr[1]["takeId"], "take-0002");
    // Media starts are exact (passed as mediaTimeMs); ends are measured.
    assert_eq!(arr[0]["coveredRanges"][0][0], 0);
    assert_eq!(arr[1]["coveredRanges"][0][0], 1000);
    assert!(
        arr[0]["enabled"].as_bool().unwrap()
            && arr[1]["enabled"].as_bool().unwrap()
    );

    // Preview a take's audio — 200, and a Range request 206.
    let (status, _) = send(
        &env,
        get(&format!("/v2/episodes/{id}/takes/take-0001/audio")),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let ranged = Request::builder()
        .uri(format!("/v2/episodes/{id}/takes/take-0001/audio"))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);

    // Disable take 2 → rebuild drops its unique line ("dos").
    let (status, body) = send(
        &env,
        post_json(
            &format!("/v2/episodes/{id}/takes/select"),
            serde_json::json!({ "enabled": { "take-0002": false } }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "select body: {body}");
    assert_eq!(body["totalLines"], 1, "only take 1's line remains");

    // Deleting the only enabled take is refused.
    let (status, _) = send(
        &env,
        delete_req(&format!("/v2/episodes/{id}/takes/take-0001")),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Re-enable + reorder (take 2 wins overlaps), then delete take 1 → ok.
    let (status, _) = send(
        &env,
        post_json(
            &format!("/v2/episodes/{id}/takes/select"),
            serde_json::json!({ "order": ["take-0002", "take-0001"],
                 "enabled": { "take-0002": true } }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(
        &env,
        delete_req(&format!("/v2/episodes/{id}/takes/take-0001")),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // One take left; deleting it is refused (can't remove the only take).
    let (_, takes) = send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(takes["takes"].as_array().unwrap().len(), 1);
    let (status, _) = send(
        &env,
        delete_req(&format!("/v2/episodes/{id}/takes/take-0002")),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

// ── Anki (no live Anki: upstream error mapping only) ─────────────────────

#[tokio::test]
async fn anki_routes_map_connection_failure_to_bad_gateway() {
    let env = test_env();

    let (status, _) = send(&env, get("/v2/anki/decks")).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);

    let (status, _) = send(
        &env,
        post_json(
            "/v2/anki/import",
            serde_json::json!({ "lang": "xx",
                 "deck": "Mining",
                 "wordField": "Word" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn info_reports_version_and_build_stamp_behind_auth() {
    let env = test_env();
    let (status, body) = send(&env, get("/v2/info")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["service"], "savi-daemon");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    assert!(!body["gitSha"].as_str().unwrap().is_empty());

    // No credential → 401, like every other route.
    let bare = Request::builder()
        .uri("/v2/info")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(bare).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn episode_lang_tag_updates_sidecar_durably() {
    let env = test_env();
    write_sidecar(&env, "ep-null", None, &[(0, "hola mundo", 0, 1000)]);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/episodes/ep-null/lang",
            serde_json::json!({ "lang": "ES" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "es"); // normalized lowercase

    let (_, listed) = send(&env, get("/v2/episodes")).await;
    assert_eq!(listed["episodes"][0]["lang"], "es");

    // Garbage lang / unknown episode → 4xx.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episodes/ep-null/lang",
            serde_json::json!({ "lang": "e s!" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episodes/nope/lang",
            serde_json::json!({ "lang": "es" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ── Audio sync surface (sync-manifest / subtitles / delete) ───────────────

/// md5("hello world") — proves the manifest hashes the actual bytes.
const HELLO_MD5: &str = "5eb63bbbe01eeed093cb22bb8f5acdc3";

/// Seed a captured episode end-to-end on disk: take store (subtitles + two
/// takes), deliverable sidecar + audio (`b"hello world"`), and a recap file.
/// Returns the library id (`SyncShow/Ep1`-style).
fn seed_synced_episode(
    env: &TestEnv,
    episode_id: &str,
    capture_id: &str,
    show: &str,
    ep: &str,
) -> String {
    let lib = &env.state.config.library_dir;
    let src = lib.join("src.m4a");
    std::fs::write(&src, b"take-bytes").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        lib,
        episode_id,
        capture_id,
        Some(show.into()),
        None,
        Some(ep.into()),
        Some("ja".into()),
        "srt",
    )
    .unwrap();
    store
        .write_subtitles("1\n00:00:00,000 --> 00:00:01,000\nhi\n", "srt")
        .unwrap();
    store.add_take(&src, vec![(0, 1000)], 111).unwrap();
    store.add_take(&src, vec![(500, 2000)], 999).unwrap();
    let id = store.library_id().to_string();

    write_sidecar(env, &id, Some("ja"), &[(0, "hi", 0, 1000)]);
    std::fs::write(env.state.audio_path(&id), b"hello world").unwrap();
    std::fs::write(env.state.recap_audio_path(&id), b"recap-bytes").unwrap();
    id
}

#[test]
fn sync_provenance_vacant_restore_reserves_capture_destination() {
    let env = test_env();
    let library = &env.state.config.library_dir;
    let id = "Show/Ep";
    with_recording_writer(library, id, Some("bob"), |store| {
        assert!(store.is_none());
        assert!(episode_store::library_id_lock(library, id)
            .held_by_current_thread());
        let restored = library.join("Show/Ep.m4a");
        std::fs::create_dir_all(restored.parent().unwrap()).unwrap();
        std::fs::write(restored, b"restored bytes").unwrap();
        Ok(())
    })
    .unwrap();
    let capture = episode_store::EpisodeStore::open_or_create(
        library,
        "new-capture",
        "new-capture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_eq!(capture.library_id(), "Show/Ep (2)");
    assert_eq!(
        std::fs::read(library.join("Show/Ep.m4a")).unwrap(),
        b"restored bytes"
    );
}

#[tokio::test]
async fn sync_provenance_live_capture_rejects_foreign_split_writes() {
    let env = test_env();
    let base = &env.state.config.cloud_url;
    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let start = send(
        &env,
        post_json_split(
            "/v2/capture/start",
            &alice,
            serde_json::json!({
                "episodeId": "writer-scope-fixture",
                "audio": false,
            }),
        ),
    )
    .await;
    assert_eq!(start.0, StatusCode::OK);
    let id = start.1["captureId"].as_str().unwrap();
    let track = |jwt, text| {
        post_json_split(
            "/v2/capture/subtitles",
            jwt,
            serde_json::json!({
                "captureId": id, "content": text, "format": "srt",
            }),
        )
    };
    assert_eq!(
        send(&env, track(&alice, "original")).await.0,
        StatusCode::OK
    );

    let refreshed = auth_jwt::test_keys::renewed_token("alice");
    assert_ne!(refreshed, alice);
    assert_eq!(
        send(&env, track(&refreshed, "refreshed")).await.0,
        StatusCode::OK
    );

    let bob = auth_jwt::test_keys::token("bob");
    assert_eq!(
        send(&env, track(&bob, "foreign")).await.0,
        StatusCode::CONFLICT
    );
    env.state.outbox.bind(base, "bob");
    provision_owner(&env, "bob").await;
    assert_eq!(
        send(&env, track(&bob, "foreign verified")).await.0,
        StatusCode::CONFLICT
    );
    let mut chunk = get_split(
        &format!("/v2/capture/chunk?captureId={id}&segmentId=s1"),
        &bob,
    );
    *chunk.method_mut() = Method::POST;
    *chunk.body_mut() = Body::from("synthetic duplicate");
    assert_eq!(send(&env, chunk).await.0, StatusCode::CONFLICT);

    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let kept = manager.take(id).unwrap();
    assert_eq!(kept.subtitles.unwrap().0, "refreshed");
    assert!(kept.segments.is_empty());
    assert_eq!(kept.sync_owner, env.state.outbox.producer("alice").0);
}

#[tokio::test]
async fn sync_provenance_offline_live_write_cannot_inherit_capture_owner() {
    let env = test_env();
    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let start = send(
        &env,
        post_json_split(
            "/v2/capture/start",
            &alice,
            serde_json::json!({
                "episodeId": "offline-scope-fixture",
                "requirePlaybackGeneration": true,
                "audio": false,
            }),
        ),
    )
    .await;
    assert_eq!(start.0, StatusCode::OK);
    let id = start.1["captureId"].as_str().unwrap();
    let generation = start.1["playbackGeneration"].as_str().unwrap();
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let manifest = manager.root().join(id).join("manifest.json");
    let owner_before = std::fs::read(&manifest).unwrap();
    let stale = post_json(
        "/v2/capture/subtitles",
        serde_json::json!({
            "captureId": id, "content": "stale offline write", "format": "srt",
        }),
    );
    assert_eq!(send(&env, stale).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&manifest).unwrap(), owner_before);

    for req in [
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": id, "playbackGeneration": generation,
                "content": "kept locally", "format": "srt",
            }),
        ),
        post_json_split(
            "/v2/capture/subtitles",
            &alice,
            serde_json::json!({
                "captureId": id,
                "playbackGeneration": generation,
                "content": "still kept locally",
                "format": "srt",
            }),
        ),
    ] {
        assert_eq!(send(&env, req).await.0, StatusCode::OK);
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest).unwrap()).unwrap();
    assert!(manifest["syncOwner"].is_null());
    let kept = manager.take(id).unwrap();
    assert_eq!(kept.subtitles.unwrap().0, "still kept locally");
    assert!(kept.sync_owner.is_none());
}

#[tokio::test]
async fn sync_provenance_offline_transcript_finishes_separately() {
    let env = test_env();
    let (_, captured_subtitles) = seed_owned_sync_capture(&env).await;
    let start = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({"episodeId": "fixture", "audio": false}),
        ),
    )
    .await;
    assert_eq!(start.0, StatusCode::OK);
    let id = start.1["captureId"].as_str().unwrap();
    let track = "1
00:00:00,000 --> 00:00:01,000
kept offline
";
    assert_eq!(
        send(
            &env,
            post_json(
                "/v2/capture/subtitles",
                serde_json::json!({
                    "captureId": id, "content": track, "format": "srt",
                })
            )
        )
        .await
        .0,
        StatusCode::OK
    );
    let finish = send(
        &env,
        post_json("/v2/capture/finish", serde_json::json!({"captureId": id})),
    )
    .await;
    assert_eq!(finish.0, StatusCode::OK);
    assert_eq!(finish.1["transcriptOnly"], true);
    let local = std::path::PathBuf::from(
        finish.1["localTranscriptPath"].as_str().unwrap(),
    );
    assert!(local
        .starts_with(env.state.config.library_dir.join(".local-transcripts")));
    assert_eq!(std::fs::read_to_string(local).unwrap(), track);
    assert_eq!(
        std::fs::read_to_string(captured_subtitles).unwrap(),
        "original"
    );
}

#[test]
fn sync_provenance_new_capture_does_not_adopt_restored_files() {
    let env = test_env();
    let library = &env.state.config.library_dir;
    let existing = library.join("Show/Ep.recap.m4a");
    std::fs::create_dir_all(existing.parent().unwrap()).unwrap();
    std::fs::write(&existing, b"previous recording").unwrap();
    let store = episode_store::EpisodeStore::open_or_create(
        library,
        "fixture",
        "fixture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_ne!(store.library_id(), "Show/Ep");
    assert_eq!(std::fs::read(existing).unwrap(), b"previous recording");
}

#[tokio::test]
async fn sync_provenance_restore_rejects_foreign_overwrite() {
    let env = test_env();
    let (id, _) = seed_owned_sync_capture(&env).await;
    let audio = env.state.audio_path(&id);
    let sidecar = std::fs::read_to_string(env.state.sidecar_path(&id)).unwrap();
    let uri = format!("/v2/episodes/{}/restore", id.replace('/', "%2F"));
    let payload = serde_json::json!({
        "audioBase64": "bmV3LWF1ZGlv",
        "sidecarJson": sidecar,
    });

    env.state.outbox.bind(&env.state.config.cloud_url, "bob");
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    let foreign =
        send(&env, post_json_split(&uri, &bob, payload.clone())).await;
    assert_eq!(foreign.0, StatusCode::CONFLICT);
    assert_eq!(
        foreign.1["error"],
        "This local recording belongs to another sync account"
    );
    assert_eq!(std::fs::read(&audio).unwrap(), b"original");

    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    // The owner passes the account check, but restores must never
    // replace a live take store, even for its verified owner.
    let owned =
        send(&env, post_json_split(&uri, &alice, payload.clone())).await;
    assert_eq!(owned.0, StatusCode::CONFLICT);
    assert_eq!(owned.1["error"], "restore would replace a local take store");
    assert_eq!(std::fs::read(&audio).unwrap(), b"original");

    let vacant = "/v2/episodes/Recovered/restore";
    let restored = send(&env, post_json_split(vacant, &alice, payload)).await;
    assert_eq!(restored.0, StatusCode::OK, "{}", restored.1);
    assert_eq!(
        std::fs::read(env.state.audio_path("Recovered")).unwrap(),
        b"new-audio"
    );
}

#[tokio::test]
async fn sync_provenance_transcript_rejects_foreign_overwrite() {
    let env = test_env();
    let (_, subtitles) = seed_owned_sync_capture(&env).await;
    let payload = serde_json::json!({
        "episodeId": "fixture",
        "content": "updated",
        "format": "srt",
    });
    let uri = "/v2/episode/transcript";
    env.state.outbox.bind(&env.state.config.cloud_url, "bob");
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    assert_eq!(
        send(&env, post_json_split(uri, &bob, payload.clone()))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(std::fs::read_to_string(&subtitles).unwrap(), "original");

    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    assert_eq!(
        send(&env, post_json_split(uri, &alice, payload)).await.0,
        StatusCode::OK
    );
    assert_eq!(std::fs::read_to_string(&subtitles).unwrap(), "updated");
}

async fn seed_owned_sync_capture(
    env: &TestEnv,
) -> (String, std::path::PathBuf) {
    let library = &env.state.config.library_dir;
    let mut episode = episode_store::EpisodeStore::open_or_create(
        library,
        "fixture",
        "fixture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    let id = episode.library_id().to_string();
    let audio = env.state.audio_path(&id);
    write_sidecar(env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    std::fs::write(&audio, b"original").unwrap();
    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(env, "alice").await;
    let owner = env.state.outbox.producer("alice");
    episode
        .add_captured_take(&audio, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    episode.write_subtitles("original", "srt").unwrap();
    (id, episode.subtitles_path())
}

#[tokio::test]
async fn sync_manifest_allows_only_the_verified_capture_owner() {
    let env = test_env();
    let lib = &env.state.config.library_dir;
    let audio = lib.join("test-take.m4a");
    std::fs::write(&audio, b"synthetic audio").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        lib,
        "ep",
        "capture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        Some("xx".into()),
        "srt",
    )
    .unwrap();
    let id = store.library_id().to_string();
    write_sidecar(&env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    let uri = format!("/v2/episodes/{}/sync-manifest", id.replace('/', "%2F"));
    let base = &env.state.config.cloud_url;
    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let owner = env.state.outbox.producer("alice");
    let alice_manifest = || get_split(&uri, &alice);

    assert_eq!(
        send(&env, alice_manifest()).await.1["driveSyncEligible"],
        false
    );
    store
        .add_captured_take(&audio, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    assert_eq!(
        send(&env, alice_manifest()).await.1["driveSyncEligible"],
        true
    );
    assert_eq!(send(&env, get(&uri)).await.1["driveSyncEligible"], false);

    env.state.outbox.bind(base, "bob");
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    let bob_manifest = || get_split(&uri, &bob);
    assert_eq!(
        send(&env, bob_manifest()).await.1["driveSyncEligible"],
        false
    );
    let owner = env.state.outbox.producer("bob");
    store
        .add_captured_take(&audio, vec![(1000, 2000)], 2000, owner.0.as_deref())
        .unwrap();
    assert_eq!(
        send(&env, bob_manifest()).await.1["driveSyncEligible"],
        false
    );

    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    assert_eq!(
        send(&env, alice_manifest()).await.1["driveSyncEligible"],
        false
    );
}

#[tokio::test]
async fn sync_manifest_refuses_automatic_delete_after_recapture() {
    let env = test_env();
    let lib = &env.state.config.library_dir;
    let src = lib.join("recapture.m4a");
    std::fs::write(&src, b"original").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        lib,
        "ep",
        "recapture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    let id = store.library_id().to_string();
    write_sidecar(&env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    let audio_path = env.state.audio_path(&id);
    std::fs::write(&audio_path, b"original").unwrap();
    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let owner = env.state.outbox.producer("alice");
    store
        .add_captured_take(&src, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    let episode_url = format!("/v2/episodes/{}", id.replace('/', "%2F"));
    let manifest =
        || get_split(&format!("{episode_url}/sync-manifest"), &alice);
    let old = send(&env, manifest()).await.1;
    let version = old["syncVersion"].as_str().unwrap();
    assert!(old["files"].as_array().unwrap()[0]["sha256"].is_string());
    let delete = |query: &str| {
        let mut req = get_split(&format!("{episode_url}{query}"), &alice);
        *req.method_mut() = Method::DELETE;
        req
    };
    assert_eq!(send(&env, delete("")).await.0, StatusCode::CONFLICT);
    std::fs::write(&audio_path, b"changed!").unwrap();
    assert_eq!(
        send(&env, delete(&format!("?syncVersion={version}")))
            .await
            .0,
        StatusCode::CONFLICT
    );
    std::fs::write(&audio_path, b"original").unwrap();
    // A new take with the same deliverable bytes is still another capture
    // version.
    store
        .add_captured_take(&src, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    assert_ne!(send(&env, manifest()).await.1["syncVersion"], version);
    let stale = format!("?syncVersion={version}");
    assert_eq!(send(&env, delete(&stale)).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&audio_path).unwrap(), b"original");
    let current = send(&env, manifest()).await.1;
    let version = current["syncVersion"].as_str().unwrap();
    store
        .add_captured_take(&src, vec![(1000, 2000)], 2000, None)
        .unwrap();
    std::fs::write(&audio_path, b"new local").unwrap();
    assert_eq!(
        send(&env, delete(&format!("?syncVersion={version}")))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(std::fs::read(&audio_path).unwrap(), b"new local");
    assert_eq!(send(&env, delete("?force=true")).await.0, StatusCode::OK);
    assert!(!audio_path.exists());

    let mut fresh = episode_store::EpisodeStore::open_or_create(
        lib,
        "ep",
        "recapture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_eq!(fresh.library_id(), id);
    write_sidecar(&env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    std::fs::write(&audio_path, b"original").unwrap();
    fresh
        .add_captured_take(&src, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    let fresh_manifest = send(&env, manifest()).await.1;
    assert_ne!(fresh_manifest["syncVersion"], old["syncVersion"]);
    let ack = |token: &str| {
        let mut req = post_json_split(
            &format!("{episode_url}/sync-manifest"),
            token,
            fresh_manifest.clone(),
        );
        *req.method_mut() = Method::DELETE;
        req
    };
    let bob = auth_jwt::test_keys::token("bob");
    assert_eq!(send(&env, ack(&bob)).await.0, StatusCode::CONFLICT);
    assert!(audio_path.exists());
    assert_eq!(send(&env, ack(&alice)).await.0, StatusCode::OK);
    assert!(!audio_path.exists());
}

#[tokio::test]
async fn sync_ack_rechecks_a_finish_claimed_after_verification() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "late_finish",
        "late_finish",
        "FinishShow",
        "Ep",
    );
    let uri = "/v2/episodes/FinishShow%2FEp/sync-manifest";
    let (status, manifest) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let library = env.state.config.library_dir.clone();
    let (claimed, permit) = std::sync::mpsc::channel();
    let result = delete_checked(
        env.state.clone(),
        id.clone(),
        false,
        None,
        None,
        Some(serde_json::from_value(manifest).unwrap()),
        move || {
            let manager = capture::CaptureManager::global(&library);
            let capture_id = manager
                .start(
                    "late_finish".into(),
                    None,
                    None,
                    None,
                    None,
                    Some(false),
                    None,
                )
                .unwrap();
            assert_eq!(capture_id, "late_finish");
            let request = capture::FinishRequest::Client(None);
            let (_, pending) = manager
                .take_for_finish(&capture_id, request, || {})
                .unwrap()
                .expect("the active session must be claimed");
            assert!(!manager.is_active(&capture_id));
            claimed.send(pending).unwrap();
        },
    )
    .await;
    assert_eq!(
        result.err().expect("capture must block reclaim").status,
        StatusCode::CONFLICT
    );

    let store = env.state.config.library_dir.join(".episodes/late_finish");
    assert!(store.join("takes/take-0001/take.json").is_file());
    assert!(store.join("takes/take-0002/take.json").is_file());
    assert!(store.join("subtitles.srt").is_file());
    assert!(env.state.audio_path(&id).is_file());
    assert!(env.state.sidecar_path(&id).is_file());
    assert!(env.state.recap_audio_path(&id).is_file());
    drop(permit.recv().unwrap());

    let (status, current) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(current["capturing"], false);
    let mut ack = post_json(uri, current);
    *ack.method_mut() = axum::http::Method::DELETE;
    assert_eq!(send(&env, ack).await.0, StatusCode::OK);
    assert!(!store.exists());
}

#[tokio::test]
async fn sync_ack_preserves_takes_if_a_record_is_unreadable() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "broken_take",
        "broken_take",
        "TakeShow",
        "Ep",
    );
    let uri = "/v2/episodes/TakeShow%2FEp/sync-manifest";
    let (status, manifest) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let store = env.state.config.library_dir.join(".episodes/broken_take");
    let enabled = store.join("takes/take-0001/take.json");
    let disabled = store.join("takes/take-0002/take.json");
    let mut record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&disabled).unwrap()).unwrap();
    record["enabled"] = false.into();
    std::fs::write(&disabled, record.to_string()).unwrap();
    std::fs::write(&enabled, "{unreadable").unwrap();

    let mut ack = post_json(uri, manifest);
    *ack.method_mut() = axum::http::Method::DELETE;
    assert_eq!(send(&env, ack).await.0, StatusCode::CONFLICT);
    assert!(store.join("takes/take-0001/take.m4a").is_file());
    assert!(store.join("takes/take-0002/take.m4a").is_file());
    assert!(env.state.audio_path(&id).is_file());
}

#[tokio::test]
async fn sync_ack_rejects_a_rebuild_and_accepts_the_current_files() {
    let env = test_env();
    let id = seed_synced_episode(&env, "netflix:sync", "cap", "Show", "Ep");
    let uri = "/v2/episodes/Show%2FEp/sync-manifest";
    let ack = |body| {
        let mut req = post_json(uri, body);
        *req.method_mut() = axum::http::Method::DELETE;
        req
    };
    let (status, old) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let audio = env.state.audio_path(&id);
    let pending = episode_store::store_lock("cap").register_finish();
    let (_, during_finish) = send(&env, get(uri)).await;
    assert_eq!(during_finish["capturing"], true);
    assert_eq!(send(&env, ack(old.clone())).await.0, StatusCode::CONFLICT);
    assert!(audio.exists());
    drop(pending);

    let store_dir = env.state.config.library_dir.join(".episodes/cap");
    let subtitles = store_dir.join("subtitles.srt");
    std::fs::write(&subtitles, b"rebuilt subtitles").unwrap();
    assert_eq!(send(&env, ack(old)).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&subtitles).unwrap(), b"rebuilt subtitles");
    assert!(audio.exists());

    let (_, current) = send(&env, get(uri)).await;
    let secondary = store_dir.join("subtitles.vtt");
    std::fs::write(&secondary, b"a different full track").unwrap();
    assert_eq!(
        send(&env, ack(current.clone())).await.0,
        StatusCode::CONFLICT
    );
    assert!(audio.exists());
    assert!(subtitles.exists());
    assert!(secondary.exists());
    assert_eq!(
        send(&env, delete_req("/v2/episodes/Show%2FEp")).await.0,
        StatusCode::CONFLICT
    );

    std::fs::remove_file(secondary).unwrap();
    std::fs::write(&audio, b"rebuilt").unwrap();
    assert_eq!(send(&env, ack(current)).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&audio).unwrap(), b"rebuilt");
    let (_, current) = send(&env, get(uri)).await;
    assert_eq!(send(&env, ack(current)).await.0, StatusCode::OK);
    assert!(!audio.exists());
}

#[tokio::test]
async fn sync_manifest_reports_hashes_identity_and_quiescence() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "netflix:sync-ep",
        "sync_cap",
        "SyncShow",
        "Ep1",
    );
    assert_eq!(id, "SyncShow/Ep1");

    let (status, m) =
        send(&env, get("/v2/episodes/SyncShow%2FEp1/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK, "manifest: {m}");
    assert_eq!(m["episodeId"], "SyncShow/Ep1");
    assert_eq!(
        m["captureId"], "sync_cap",
        "identity is the capture id, not the path"
    );
    assert_eq!(m["lang"], "ja");
    assert_eq!(m["capturing"], false);
    assert_eq!(m["lastTakeAtMs"], 999, "newest take, not the first");
    assert_eq!(m["subtitlesFormat"], "srt");

    let files = m["files"].as_array().unwrap();
    let kinds: Vec<&str> =
        files.iter().map(|f| f["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["audio", "sidecar", "recap", "subtitles"], "{m}");
    let audio = files.iter().find(|f| f["kind"] == "audio").unwrap();
    assert_eq!(audio["md5"], HELLO_MD5, "md5 must be of the real bytes");
    assert_eq!(audio["size"], 11);
}

#[tokio::test]
async fn capture_transcript_finish_switches_sync_and_playback_to_new_format() {
    let env = test_env();
    let episode = "netflix:format-change";
    let capture_id = capture::safe(episode);
    let id =
        seed_synced_episode(&env, episode, &capture_id, "Format", "Episode");
    assert_eq!(id, "Format/Episode");
    let lib = &env.state.config.library_dir;
    let dir = lib.join(".episodes").join(&capture_id);
    let original = std::fs::read(dir.join("subtitles.srt")).unwrap();
    let track = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nnew track\n";
    for (route, body) in [
        (
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": episode, "audio": false
            }),
        ),
        (
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id, "content": track, "format": "vtt"
            }),
        ),
    ] {
        let (status, reply) = send(&env, post_json(route, body)).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }
    let (status, finished) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({
                "captureId": capture_id
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{finished}");
    assert_eq!(finished["transcriptOnly"], true);
    assert_eq!(std::fs::read(dir.join("subtitles.srt")).unwrap(), original);
    assert_eq!(
        std::fs::read(dir.join("subtitles.vtt")).unwrap(),
        track.as_bytes()
    );

    let (status, manifest) =
        send(&env, get("/v2/episodes/Format%2FEpisode/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK, "{manifest}");
    assert_eq!(manifest["subtitlesFormat"], "vtt");
    assert_eq!(manifest["lastTakeAtMs"], 999);
    let entry = manifest["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["kind"] == "subtitles")
        .unwrap();
    use sha2::Digest;
    let bytes = track.as_bytes();
    let md5 = format!("{:x}", md5::Md5::digest(bytes));
    let sha256 = format!("{:x}", sha2::Sha256::digest(bytes));
    assert_eq!(entry["size"], bytes.len() as u64);
    assert_eq!(entry["md5"], md5);
    assert_eq!(entry["sha256"], sha256);

    let reply = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/Format%2FEpisode/subtitles"))
        .await
        .unwrap();
    assert_eq!(reply.status(), StatusCode::OK);
    let body = reply.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(body.as_ref(), track.as_bytes());
    assert_eq!(episode_transcript(lib, episode).unwrap(), ["new track"]);
}

#[tokio::test]
async fn sync_manifest_flat_ingest_has_no_capture_identity() {
    let env = test_env();
    write_sidecar(&env, "flat-ep", Some("es"), &[(0, "hola", 0, 1000)]);
    std::fs::write(env.state.audio_path("flat-ep"), b"hello world").unwrap();

    let (status, m) =
        send(&env, get("/v2/episodes/flat-ep/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK, "manifest: {m}");
    assert!(m["captureId"].is_null());
    assert!(m["lastTakeAtMs"].is_null());
    assert!(m["subtitlesFormat"].is_null());
    let kinds: Vec<&str> = m["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, vec!["audio", "sidecar"]);

    let (status, _) = send(&env, get("/v2/episodes/nope/sync-manifest")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn raw_sidecar_bytes_match_the_manifest_md5() {
    use md5::Digest;
    let env = test_env();
    seed_synced_episode(&env, "netflix:raw-ep", "raw_cap", "RawShow", "Ep1");

    // The manifest hashes the ON-DISK sidecar file.
    let (_, m) =
        send(&env, get("/v2/episodes/RawShow%2FEp1/sync-manifest")).await;
    let want = m["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["kind"] == "sidecar")
        .unwrap()["md5"]
        .as_str()
        .unwrap()
        .to_string();

    // The raw endpoint must serve byte-identical content (same md5) — this is
    // what makes upload verification consistent (parsed /v2/episodes/{id}
    // re-serializes and would NOT match).
    let res = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/RawShow%2FEp1/sidecar"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()[header::CONTENT_TYPE].to_str().unwrap(),
        "application/json"
    );
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let got: String = md5::Md5::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(got, want, "raw sidecar md5 must equal the manifest md5");
}

#[tokio::test]
async fn subtitles_route_serves_the_raw_track() {
    let env = test_env();
    seed_synced_episode(&env, "netflix:subs-ep", "subs_cap", "SubsShow", "Ep1");

    let res = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/SubsShow%2FEp1/subtitles"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()[header::CONTENT_TYPE].to_str().unwrap(),
        "text/plain; charset=utf-8"
    );
    let body = res.into_body().collect().await.unwrap().to_bytes();
    assert!(String::from_utf8_lossy(&body)
        .contains("00:00:00,000 --> 00:00:01,000"));

    // Flat ingests have no preserved subtitle track.
    write_sidecar(&env, "flat-ep", None, &[(0, "hola", 0, 1000)]);
    let (status, _) = send(&env, get("/v2/episodes/flat-ep/subtitles")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn subtitles_route_reads_the_same_finalized_library_source_as_audio() {
    let primary = test_env();
    let secondary = test_env();
    seed_synced_episode(
        &secondary,
        "netflix:secondary",
        "secondary_cap",
        "Shared",
        "Ep1",
    );
    std::fs::write(
        primary
            .state
            .config
            .library_dir
            .join(".library-sources.json"),
        serde_json::to_vec(&vec![&secondary.state.config.library_dir]).unwrap(),
    )
    .unwrap();
    let response = build_router(primary.state.clone())
        .oneshot(get("/v2/episodes/Shared%2FEp1/subtitles"))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert!(String::from_utf8_lossy(&body).contains("hi"));
    assert!(!primary
        .state
        .config
        .library_dir
        .join(".episodes/secondary_cap")
        .exists());
}

/// A fully-enabled multi-take store IS reclaimed by the sync ack (0.44.8).
///
/// The deliverable in Drive is rebuilt from the enabled takes, so it already
/// holds everything audible; what reclaiming costs is the ability to re-cut
/// later. Refusing instead meant NOTHING was ever reclaimed — every episode in
/// a real library had drifted past one take, so 500 MB of stores sat forever
/// beside a fully-synced cloud copy.
///
/// A later re-watch is not stranded: the sync loop imports the cloud
/// deliverable back as a take before uploading, so coverage still only expands.
#[tokio::test]
async fn the_sync_ack_reclaims_a_fully_enabled_multi_take_store() {
    let env = test_env();
    let _ = seed_synced_episode(
        &env,
        "netflix:keep-ep",
        "keep_cap",
        "KeepShow",
        "Ep1",
    );

    let (status, body) =
        send(&env, delete_req("/v2/episodes/KeepShow%2FEp1")).await;
    assert_eq!(status, StatusCode::OK, "sync ack should reclaim: {body}");

    let lib = env.state.config.library_dir.clone();
    assert!(
        !lib.join(".episodes/keep_cap").exists(),
        "the take store is reclaimed"
    );
    assert!(
        !lib.join("KeepShow/Ep1.m4a").exists(),
        "and so is the deliverable"
    );
}

/// A DISABLED take still blocks the sync ack.
///
/// It is a decision recorded nowhere else: the deliverable is precisely the
/// version without that take, so the cloud copy cannot say what was excluded,
/// nor let the user put it back. This is the case 0.32.1 was really protecting.
#[tokio::test]
async fn a_disabled_take_still_survives_the_sync_ack() {
    let env = test_env();
    let _ = seed_synced_episode(
        &env,
        "netflix:off-ep",
        "off_cap",
        "OffShow",
        "Ep1",
    );

    // Flip the flag on disk rather than through `takes/select`: that route
    // rebuilds the deliverable with ffmpeg, and this fixture's "audio" is a
    // few literal bytes. The guard under test reads the stored flag.
    let take_json = env
        .state
        .config
        .library_dir
        .join(".episodes/off_cap/takes/take-0001/take.json");
    let mut record: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&take_json).unwrap())
            .unwrap();
    record["enabled"] = serde_json::Value::Bool(false);
    std::fs::write(&take_json, serde_json::to_string_pretty(&record).unwrap())
        .unwrap();

    let (status, body) =
        send(&env, delete_req("/v2/episodes/OffShow%2FEp1")).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "sync ack must be refused: {body}"
    );
    assert!(
        body["error"]
            .as_str()
            .unwrap_or_default()
            .contains("disabled take"),
        "the reason must be legible to the client: {body}"
    );

    // Nothing was removed — a refusal that half-deleted would be worse than
    // either outcome — and the takes API still works.
    let lib = env.state.config.library_dir.clone();
    assert!(
        lib.join(".episodes/off_cap").exists(),
        "the take store must remain"
    );
    assert!(
        lib.join("OffShow/Ep1.m4a").exists(),
        "the deliverable must remain"
    );
    let (status, _) = send(&env, get("/v2/episodes/OffShow%2FEp1/takes")).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn delete_episode_removes_every_artifact_and_prunes_the_show_dir() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "netflix:del-ep",
        "del_cap",
        "DelShow",
        "Ep1",
    );
    let lib = env.state.config.library_dir.clone();

    // `force` = the user asked for this episode to be gone. Without it a
    // multi-take store is protected (see the test below), because the takes
    // exist nowhere else.
    let (status, body) =
        send(&env, delete_req("/v2/episodes/DelShow%2FEp1?force=true")).await;
    assert_eq!(status, StatusCode::OK, "delete: {body}");
    assert_eq!(body["ok"], true);
    let deleted: Vec<&str> = body["deleted"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d.as_str().unwrap())
        .collect();
    assert!(deleted.contains(&"DelShow/Ep1.m4a"), "{body}");
    assert!(deleted.contains(&".episodes/del_cap"), "{body}");

    assert!(!env.state.audio_path(&id).exists());
    assert!(!env.state.sidecar_path(&id).exists());
    assert!(!env.state.recap_audio_path(&id).exists());
    assert!(
        !lib.join(".episodes/del_cap").exists(),
        "take store must be gone"
    );
    assert!(
        !lib.join("DelShow").exists(),
        "emptied show dir must be pruned"
    );

    let (_, listed) = send(&env, get("/v2/episodes")).await;
    assert_eq!(listed["episodes"].as_array().unwrap().len(), 0);

    // Idempotence boundary: a second delete has nothing to act on.
    let (status, _) =
        send(&env, delete_req("/v2/episodes/DelShow%2FEp1")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_queued_ack_cannot_delete_a_byte_identical_restore() {
    use base64::Engine as _;
    let env = test_env();
    let id = "Flat/Queued";
    write_sidecar(&env, id, Some("ja"), &[(0, "hi", 0, 1000)]);
    let audio_path = env.state.audio_path(id);
    let sidecar_path = env.state.sidecar_path(id);
    std::fs::write(&audio_path, b"same audio").unwrap();
    let uri = "/v2/episodes/Flat%2FQueued/sync-manifest";
    let restore = "/v2/episodes/Flat%2FQueued/restore";
    let (status, old) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let ack = |body| {
        let mut request = post_json(uri, body);
        *request.method_mut() = axum::http::Method::DELETE;
        request
    };
    let queued = ack(old.clone());
    let b64 = base64::engine::general_purpose::STANDARD;
    let body = serde_json::json!({
        "audioBase64": b64.encode(b"same audio"),
        "sidecarJson": std::fs::read_to_string(&sidecar_path).unwrap(),
    });

    assert_eq!(
        send(&env, post_json(restore, body.clone())).await.0,
        StatusCode::OK
    );
    let (status, listed) = send(&env, get("/v2/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(listed["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["id"] == id));
    assert_eq!(send(&env, queued).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&audio_path).unwrap(), b"same audio");
    assert!(sidecar_path.exists());
    assert_eq!(
        send(&env, delete_req("/v2/episodes/Flat%2FQueued")).await.0,
        StatusCode::CONFLICT,
    );

    let (_, first_restore) = send(&env, get(uri)).await;
    assert_eq!(first_restore["files"], old["files"]);
    assert_eq!(send(&env, post_json(restore, body)).await.0, StatusCode::OK);
    let (_, current) = send(&env, get(uri)).await;
    assert_eq!(current["files"], first_restore["files"]);
    assert_ne!(current["restoreRevision"], first_restore["restoreRevision"]);
    assert_eq!(send(&env, ack(first_restore)).await.0, StatusCode::CONFLICT);
    assert_eq!(send(&env, ack(current)).await.0, StatusCode::OK);
    assert!(!audio_path.exists());
    assert!(!sidecar_path.exists());
    assert!(!episode_store::restore_revision_path(
        &env.state.config.library_dir,
        id
    )
    .exists());
}

#[tokio::test]
async fn restore_preserves_distinct_flat_episode_files() {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let env = test_env();
    let id = "Flat/Local";
    write_sidecar(&env, id, Some("ja"), &[(0, "local", 0, 1000)]);
    let sidecar_path = env.state.sidecar_path(id);
    let sidecar = std::fs::read_to_string(&sidecar_path).unwrap();
    let audio = env.state.audio_path(id);
    let recap = env.state.recap_audio_path(id);
    let library = &env.state.config.library_dir;
    let subtitles = episode_store::restored_subtitles_path(library, id);
    std::fs::write(&audio, b"local").unwrap();
    std::fs::write(&subtitles, b"local subtitles").unwrap();
    let uri = "/v2/episodes/Flat%2FLocal/restore";

    for (incoming_audio, incoming_text, incoming_subs) in [
        (
            b"drive".as_slice(),
            sidecar.clone(),
            b"local subtitles".as_slice(),
        ),
        (
            b"local".as_slice(),
            sidecar.replace("local", "drive"),
            b"local subtitles".as_slice(),
        ),
        (
            b"local".as_slice(),
            sidecar.clone(),
            b"drive subtitles".as_slice(),
        ),
    ] {
        let payload = serde_json::json!({
            "audioBase64": b64.encode(incoming_audio),
            "sidecarJson": incoming_text,
            "subtitlesBase64": b64.encode(incoming_subs),
            "recapBase64": b64.encode(b"new recap"),
        });
        assert_eq!(
            send(&env, post_json(uri, payload)).await.0,
            StatusCode::CONFLICT
        );
        assert_eq!(std::fs::read(&audio).unwrap(), b"local");
        assert_eq!(std::fs::read(&subtitles).unwrap(), b"local subtitles");
        assert_eq!(std::fs::read_to_string(&sidecar_path).unwrap(), sidecar);
        assert!(!recap.exists());
        assert!(!episode_store::restore_revision_path(library, id).exists());
    }
}

#[tokio::test]
async fn restore_refuses_to_replace_an_episode_with_a_take_store() {
    use base64::Engine as _;
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "restore_store",
        "restore_store",
        "RestoreShow",
        "Taken",
    );
    let path = env.state.audio_path(&id);
    let original_audio = std::fs::read(&path).unwrap();
    let b64 = base64::engine::general_purpose::STANDARD;
    let sidecar = std::fs::read_to_string(env.state.sidecar_path(&id)).unwrap();
    let request = serde_json::json!({
        "sidecarJson": sidecar,
        "audioBase64": b64.encode(b"other audio"),
        "subtitlesBase64": b64.encode(b"other subtitles"),
    });
    let (status, body) = send(
        &env,
        post_json("/v2/episodes/RestoreShow%2FTaken/restore", request),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(std::fs::read(path).unwrap(), original_audio);
    assert!(!episode_store::restored_subtitles_path(
        &env.state.config.library_dir,
        &id,
    )
    .exists());
}

#[tokio::test]
async fn restore_writes_a_synced_episode_back_to_disk() {
    use base64::Engine as _;
    let env = test_env();
    let b64 = base64::engine::general_purpose::STANDARD;

    let sidecar = serde_json::json!({
        "title": "Restored Ep", "source": null, "lang": "ja",
        "spans": [],
        "lines": [{ "index": 0,
             "text": "hi",
             "startMs": 0,
             "endMs": 1000,
             "sourceStartMs": 0 }]
    });
    let full_subtitles =
        b"1\n00:00:00,000 --> 00:00:01,000\nA distinct full subtitle\n";
    let body = serde_json::json!({
        "sidecarJson": serde_json::to_string(&sidecar).unwrap(),
        "audioBase64": b64.encode(b"hello world"),
        "recapBase64": b64.encode(b"recap-bytes"),
        "subtitlesBase64": b64.encode(full_subtitles),
    });

    let (status, out) = send(
        &env,
        post_json("/v2/episodes/RestoreShow%2FEp1/restore", body),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "restore: {out}");
    assert_eq!(out["episodeId"], "RestoreShow/Ep1");
    assert_eq!(out["restoredSubtitles"], true);
    let response = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/RestoreShow%2FEp1/subtitles"))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(bytes.as_ref(), full_subtitles);
    let (status, manifest) =
        send(&env, get("/v2/episodes/RestoreShow%2FEp1/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(manifest["files"].as_array().unwrap().iter().any(|file| {
        file["kind"] == "subtitles" && file["size"] == full_subtitles.len()
    }));

    // The files landed where the deliverable lives.
    assert_eq!(
        std::fs::read(env.state.audio_path("RestoreShow/Ep1")).unwrap(),
        b"hello world"
    );
    assert_eq!(
        std::fs::read(env.state.recap_audio_path("RestoreShow/Ep1")).unwrap(),
        b"recap-bytes"
    );

    // And it's a first-class library episode again: listed + playable.
    let (_, listed) = send(&env, get("/v2/episodes")).await;
    let ids: Vec<&str> = listed["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"RestoreShow/Ep1"), "{listed}");
    let (status, _) =
        send(&env, get("/v2/episodes/RestoreShow%2FEp1/audio")).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn restore_rejects_bad_input() {
    use base64::Engine as _;
    let env = test_env();
    let b64 = base64::engine::general_purpose::STANDARD;

    // Corrupt sidecar → 400, nothing written.
    let bad_sidecar = serde_json::json!({
        "sidecarJson": "{not valid",
        "audioBase64": b64.encode(b"x"),
    });
    let (status, _) =
        send(&env, post_json("/v2/episodes/S%2FE/restore", bad_sidecar)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        !env.state.audio_path("S/E").exists(),
        "nothing written on a bad sidecar"
    );

    // Non-base64 audio → 400.
    let sidecar = serde_json::json!({ "title": "T",
         "source": null,
         "lang": "ja",
         "spans": [],
         "lines": [] });
    let bad_audio = serde_json::json!({
        "sidecarJson": serde_json::to_string(&sidecar).unwrap(),
        "audioBase64": "!!! not base64 !!!",
    });
    let (status, _) =
        send(&env, post_json("/v2/episodes/S%2FE/restore", bad_audio)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Traversal id → 400 (with an otherwise-valid body, so it reaches the
    // guard).
    let ok_body = serde_json::json!({
        "sidecarJson": serde_json::to_string(&sidecar).unwrap(),
        "audioBase64": b64.encode(b"x"),
    });
    let (status, _) =
        send(&env, post_json("/v2/episodes/a%2Fb%2Fc/restore", ok_body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn delete_episode_rejects_traversal_ids() {
    let env = test_env();
    for id in ["%2E%2E%2Fx", "a%2Fb%2Fc", ".hidden"] {
        let (status, _) =
            send(&env, delete_req(&format!("/v2/episodes/{id}"))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "id: {id}");
    }
}

#[tokio::test]
async fn delete_episode_conflicts_with_an_active_capture() {
    let env = capture_test_env();
    // Open a live capture session, then give the SAME capture id a finished
    // take store + deliverable — i.e. a previously-synced episode being
    // re-watched right now.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:conflict-ep",
                 "show": "NineShow",
                 "title": "Conflict" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let lib = env.state.config.library_dir.clone();
    let src = lib.join("src.m4a");
    std::fs::write(&src, b"take-bytes").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        &lib,
        "netflix:conflict-ep",
        &capture_id,
        Some("NineShow".into()),
        None,
        Some("Conflict".into()),
        None,
        "srt",
    )
    .unwrap();
    store.add_take(&src, vec![(0, 1000)], 1).unwrap();
    let id = store.library_id().to_string();
    write_sidecar(&env, &id, None, &[(0, "hi", 0, 1000)]);

    let (status, body) =
        send(&env, delete_req("/v2/episodes/NineShow%2FConflict")).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "must refuse mid-capture: {body}"
    );
    assert!(
        env.state.sidecar_path(&id).exists(),
        "nothing may be deleted on 409"
    );
}

// ── Take import (cloud → local merge) ────────────────────────────────────

/// The cross-session merge: day 1's half was synced to the cloud and locally
/// deleted; day 2 captured only the other half. Importing the synced
/// deliverable reconstructs it as a take and the rebuild covers BOTH halves.
#[tokio::test]
async fn take_import_merges_a_synced_first_half_and_is_idempotent() {
    if !ffmpeg_available() {
        eprintln!("skipping take_import test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    let id = "Import%20Show%2FEp";

    // Day 2's LOCAL capture: only the SECOND half (media 3..5s → line "dos").
    let subs = "1\n00:00:00,500 --> 00:00:01,500\nuno\n\n2\n00:00:03,600 --> \
         00:00:04,000\ndos\n";
    let b = capture_take(
        &env,
        "netflix:import-ep",
        "Import Show",
        None,
        "Ep",
        3000,
        2,
        subs,
    )
    .await;
    assert_eq!(b["episodeId"], "Import Show/Ep");
    let (_, ep) = send(&env, get(&format!("/v2/episodes/{id}"))).await;
    assert_eq!(
        ep["lines"].as_array().unwrap().len(),
        1,
        "local-only build keeps just 'dos'"
    );

    // The "remote" (day 1) deliverable: 2s of condensed audio whose sidecar
    // span map says it came from source 0..2s — the window holding "uno".
    let work = tempfile::tempdir().unwrap();
    let remote = work.path().join("remote.m4a");
    let ok = crate::proc::tool("ffmpeg")
        .args([
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=550:duration=2",
            "-c:a",
            "aac",
            "-y",
        ])
        .arg(&remote)
        .output()
        .unwrap();
    assert!(ok.status.success());
    use base64::Engine as _;
    let audio_b64 = base64::engine::general_purpose::STANDARD
        .encode(std::fs::read(&remote).unwrap());
    let sidecar_json = serde_json::json!({
        "title": "Ep", "source": null, "lang": "xx",
        "spans": [{ "sourceStartMs": 0,
             "sourceEndMs": 2000,
             "condensedStartMs": 0 }],
        "lines": []
    })
    .to_string();

    let import = serde_json::json!({
        "sidecarJson": sidecar_json,
        "audioBase64": audio_b64,
        "sourceMd5": "remote-md5-1",
        "createdAtMs": 5,
    });
    let (status, body) = send(
        &env,
        post_json(&format!("/v2/episodes/{id}/takes/import"), import.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "import body: {body}");
    assert_eq!(body["ok"], true);
    assert_eq!(body["alreadyImported"], false);
    assert_eq!(body["coveredMs"], 2000);

    // The rebuilt deliverable covers BOTH halves now.
    let (_, ep) = send(&env, get(&format!("/v2/episodes/{id}"))).await;
    assert_eq!(
        ep["lines"].as_array().unwrap().len(),
        2,
        "merged build has 'uno' AND 'dos'"
    );
    let (_, takes) = send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(
        takes["takes"].as_array().unwrap().len(),
        2,
        "the import is a real take"
    );

    // Same remote file again → recognized, not duplicated.
    let (status, body) = send(
        &env,
        post_json(&format!("/v2/episodes/{id}/takes/import"), import),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["alreadyImported"], true);
    let (_, takes) = send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(
        takes["takes"].as_array().unwrap().len(),
        2,
        "no duplicate take"
    );
}

#[tokio::test]
async fn take_import_404s_without_a_local_store() {
    let env = capture_test_env();
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episodes/No%20Show%2FNothing/takes/import",
            serde_json::json!({
                "sidecarJson": "{}", "audioBase64": "", "sourceMd5": "x"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// The show identity must survive the take store's deletion (audio sync
/// uploads then deletes local takes): `rebuild_deliverable` stamps
/// show/showId into the sidecar, and the listing falls back to it — so a
/// renamed show never splits into two groups just because the older
/// episodes' stores are gone.
#[tokio::test]
async fn listing_keeps_show_identity_after_the_take_store_is_gone() {
    if !ffmpeg_available() {
        eprintln!("skipping show-identity test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    let subs = "1\n00:00:00,500 --> 00:00:01,500\nhola\n";
    let b = capture_take(
        &env,
        "netflix:sid-ep",
        "Stamp Show",
        Some("netflix:80209013"),
        "Ep",
        0,
        2,
        subs,
    )
    .await;
    assert_eq!(b["episodeId"], "Stamp Show/Ep");

    let find = |listing: &serde_json::Value| -> serde_json::Value {
        listing["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "Stamp Show/Ep")
            .unwrap()
            .clone()
    };
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let ep = find(&listing);
    assert_eq!(ep["show"], "Stamp Show");
    assert_eq!(ep["showId"], "netflix:80209013");

    // Simulate the post-sync state: the take store is gone, only the
    // deliverable (audio + sidecar) remains.
    let store = episode_store::EpisodeStore::find_by_library_id(
        &env.state.config.library_dir,
        "Stamp Show/Ep",
    )
    .unwrap()
    .unwrap();
    std::fs::remove_dir_all(
        env.state
            .config
            .library_dir
            .join(".episodes")
            .join(store.capture_id()),
    )
    .unwrap();

    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let ep = find(&listing);
    assert_eq!(
        ep["show"], "Stamp Show",
        "sidecar fallback keeps the verbatim show"
    );
    assert_eq!(
        ep["showId"], "netflix:80209013",
        "sidecar fallback keeps the stable id"
    );
    assert_eq!(
        ep["takeCount"], 1,
        "store-less episode lists as a single take"
    );
}

// ── Orphan sweep (auto-finish abandoned captures) ────────────────────────

/// A browser quit/crash never sends capture/finish. The sweeper finishes the
/// idle session exactly like an explicit finish would, and later ops from a
/// stale extension get a clean `sessionGone` signal instead of an error.
#[tokio::test]
async fn orphan_sweep_finishes_idle_sessions_and_ops_report_session_gone() {
    if !ffmpeg_available() {
        eprintln!("skipping orphan sweep test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();

    // Open a capture (start + one audio segment + subtitles), NO finish.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:orphan-ep",
                 "show": "Orphan Show",
                 "title": "Ep",
                 "lang": "xx" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let work = tempfile::tempdir().unwrap();
    let wav = work.path().join("seg.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-y"])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    let chunk = Request::builder()
        .method("POST")
        .uri(format!(
            "/v2/capture/chunk?captureId={capture_id}\
             &segmentId=s0&mediaTimeMs=0&rate=1"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "audio/wav")
        .body(Body::from(std::fs::read(&wav).unwrap()))
        .unwrap();
    let (status, _) = send(&env, chunk).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:01,500\nhola\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);

    // A fresh session survives a generous sweep untouched.
    sweep_orphan_captures(&env.state, std::time::Duration::from_secs(3600))
        .await;
    assert!(
        manager.is_active(&capture_id),
        "active session must not be reaped early"
    );

    // Age THIS session past the threshold (the manager is process-global —
    // a zero-threshold sweep would reap other tests' live sessions too).
    manager
        .backdate_activity(&capture_id, std::time::Duration::from_secs(7200));
    sweep_orphan_captures(&env.state, std::time::Duration::from_secs(3600))
        .await;
    assert!(
        !manager.is_active(&capture_id),
        "idle session auto-finished"
    );
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    assert!(
        listing["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == "Orphan Show/Ep"),
        "auto-finish produced the episode: {listing}"
    );

    // A stale extension's ops now get sessionGone (200) — its cue to restart.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": capture_id, "seq": 1, "ops": [] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], false);
    assert_eq!(body["sessionGone"], true);
}

/// The sweep releases even an EMPTY session (nothing to finish) so it can't
/// block audio sync forever; its working dir stays for a future resume.
#[tokio::test]
async fn orphan_sweep_releases_an_empty_session() {
    let env = capture_test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:empty-orphan",
                 "title": "Ep",
                 "lang": "xx" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    manager
        .backdate_activity(&capture_id, std::time::Duration::from_secs(7200));
    sweep_orphan_captures(&env.state, std::time::Duration::from_secs(3600))
        .await;
    assert!(!manager.is_active(&capture_id), "empty session released");
}

/// One alert per burst, not one per failed write.
///
/// A full disk fails EVERY write and the tap delivers audio continuously, so
/// the unrate-limited fault rate is tens per second — and the desktop sink is a
/// modal dialog. An alert the user has to dismiss forty times is worse than no
/// alert at all. The limit lives in the daemon so every producer inherits it
/// and it can be tested without a UI.
#[tokio::test]
async fn capture_faults_are_rate_limited_before_they_reach_the_user() {
    let env = test_env();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    {
        let seen = seen.clone();
        env.state.set_fault_sink(Arc::new(move |f| {
            seen.lock().unwrap().push(f.title)
        }));
    }

    for i in 0..40 {
        env.state.report_fault(crate::CaptureFault {
            code: "disk_full".into(),
            title: format!("disk full #{i}"),
            detail: "…".into(),
        });
    }
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen.len(),
        1,
        "a burst of failures is one piece of news: {seen:?}"
    );
    assert_eq!(
        seen[0], "disk full #0",
        "and it is the FIRST one — the rest are the same news"
    );
}

/// Installing a sink is idempotent: the first shell to claim the channel keeps
/// it, so a second install cannot silently redirect the user's alerts.
#[tokio::test]
async fn the_fault_sink_is_installed_once() {
    let env = test_env();
    let first: Arc<Mutex<u32>> = Arc::default();
    let second: Arc<Mutex<u32>> = Arc::default();
    {
        let (a, b) = (first.clone(), second.clone());
        env.state
            .set_fault_sink(Arc::new(move |_| *a.lock().unwrap() += 1));
        env.state
            .set_fault_sink(Arc::new(move |_| *b.lock().unwrap() += 1));
    }
    env.state.report_fault(crate::CaptureFault {
        code: "x".into(),
        title: "x".into(),
        detail: "y".into(),
    });
    assert_eq!(*first.lock().unwrap(), 1);
    assert_eq!(*second.lock().unwrap(), 0);
}

#[tokio::test]
async fn target_mining_requires_heard_evidence_and_is_durable_without_anki() {
    let env = test_env();
    let jwt = auth_jwt::test_keys::token("owner-sub");
    env.state
        .trust
        .install(&auth_jwt::test_keys::jwks(), "owner-sub")
        .unwrap();
    let at = savi_core::event::now_ms();
    let body = serde_json::json!({"account":"owner-sub",
        "episodeId":"netflix:1",
        "tmdb":1,
        "lineStartMs":1000,
        "occurredAtMs":at,
        "lang":"xx",
        "lineText":"casa grande",
        "surface":"casa",
        "lemma":"casa",
        "gloss":"house",
        "eligible":true,
        "autoMineToAnki":false});
    let (status, _) = send(
        &env,
        post_json_split("/v2/targets/mine", &jwt, body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let mut e =
        TokenEncounter::new("xx", "casa", Some("watch:netflix:1:1000".into()));
    e.occurred_at_ms = at;
    env.state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .insert_encounter(&e)
        .unwrap();
    let mut legacy = body.clone();
    legacy.as_object_mut().unwrap().remove("eligible");
    let mut no_consent = body.clone();
    no_consent.as_object_mut().unwrap().remove("autoMineToAnki");
    for incomplete in [legacy.clone(), no_consent] {
        let (status, _) =
            send(&env, post_json_split("/v2/targets/mine", &jwt, incomplete))
                .await;
        assert_eq!(status, StatusCode::CONFLICT);
    }
    // A LAN-only client can supply a decision but no verified account.
    let (status, _) =
        send(&env, post_json("/v2/targets/mine", body.clone())).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    for (request, created) in [(body, true), (legacy, false)] {
        let (status, result) =
            send(&env, post_json_split("/v2/targets/mine", &jwt, request))
                .await;
        assert_eq!(status, StatusCode::OK, "{result}");
        assert_eq!(result["ok"], true);
        assert_eq!(result["created"], created);
        assert_eq!(result["noteId"], serde_json::Value::Null);
    }
    assert_eq!(
        env.state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_actions(100)
            .unwrap()
            .len(),
        1
    );
    let actions = env
        .state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .pending_actions(100)
        .unwrap();
    // Later knowledge evidence must keep winning.
    assert_eq!(actions[0].occurred_at_ms, at);
    let reopened = EventStore::open(&env.state.config.db_path).unwrap();
    assert!(reopened
        .target_mine_get(&actions[0].id, "owner-sub")
        .unwrap()
        .is_some());
    assert!(reopened
        .target_mine_get(&actions[0].id, "another-user")
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn target_mining_honors_eligibility_and_reconciles_lost_anki_reply() {
    let mut env = test_env();
    let jwt = auth_jwt::test_keys::token("owner-sub");
    env.state
        .trust
        .install(&auth_jwt::test_keys::jwks(), "owner-sub")
        .unwrap();
    let at = savi_core::event::now_ms();
    let body = serde_json::json!({"account":"owner-sub",
        "episodeId":"netflix:1",
        "tmdb":1,
        "lineStartMs":1000,
        "occurredAtMs":at,
        "lang":"xx",
        "lineText":"casa grande",
        "surface":"casa",
        "lemma":"casa",
        "exportToAnki":true,
        "eligible":true,
        "autoMineToAnki":true});
    let mut e =
        TokenEncounter::new("xx", "casa", Some("watch:netflix:1:1000".into()));
    e.occurred_at_ms = at;
    env.state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .insert_encounter(&e)
        .unwrap();
    for (account, expected) in [
        ("other", StatusCode::FORBIDDEN),
        ("owner-sub", StatusCode::OK),
    ] {
        let mut request = body.clone();
        request["account"] = account.into();
        request["eligible"] = false.into();
        let (status, _) =
            send(&env, post_json_split("/v2/targets/mine", &jwt, request))
                .await;
        assert_eq!(status, expected);
        assert!(env
            .state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_actions(100)
            .unwrap()
            .is_empty());
    }
    let mut added = false;
    let (anki, server) = crate::test_http::json_exchanges(6, move |request| {
        let json: serde_json::Value =
            serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap())
                .unwrap();
        let result = match json["action"].as_str().unwrap() {
            "findNotes" => {
                if added {
                    serde_json::json!([42])
                } else {
                    serde_json::json!([])
                }
            }
            "createDeck" => serde_json::json!(1),
            "modelNames" => serde_json::json!([]),
            "createModel" => serde_json::json!({}),
            "addNote" => {
                assert!(!added, "must never submit another addNote");
                assert_eq!(
                    json["params"]["note"]["options"]["allowDuplicate"],
                    false
                );
                added = true;
                // Anki committed the note, but the response was lost.
                return None;
            }
            other => panic!("unexpected action {other}"),
        };
        Some(serde_json::json!({"result":result,"error":null}).to_string())
    });
    Arc::get_mut(&mut env.state).unwrap().config.anki_url = anki;
    // Concurrent replays exercise both the durable artifact and export
    // serialization.
    let (a, b) = tokio::join!(
        send(
            &env,
            post_json_split("/v2/targets/mine", &jwt, body.clone())
        ),
        send(&env, post_json_split("/v2/targets/mine", &jwt, body))
    );
    for (status, result) in [a, b] {
        assert_eq!(status, StatusCode::OK, "{result}");
        assert_eq!(result["noteId"], 42);
        assert_eq!(result["ankiPending"], false);
    }
    assert_eq!(
        env.state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_actions(100)
            .unwrap()
            .len(),
        1
    );
    server.join().unwrap();
}

#[tokio::test]
async fn target_analysis_preserves_raw_compounds_for_hover_and_player() {
    struct SplitJapanese;
    impl Analyzer for SplitJapanese {
        fn lang(&self) -> &'static str {
            "ja"
        }
        fn analyze(&self, _: &str) -> Vec<AnalyzedToken> {
            ["理事", "長"]
                .into_iter()
                .map(|w| AnalyzedToken {
                    surface: w.into(),
                    lemma: w.into(),
                    pos: "名詞".into(),
                    pos_sub: "一般".into(),
                    reading: None,
                })
                .collect()
        }
    }
    let env = test_env();
    env.state.analyzers.preload("ja", Arc::new(SplitJapanese));
    let (status, body) = send(
        &env,
        post_json(
            "/v2/tokenize",
            serde_json::json!({"lang":"ja","text":"理事長"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"][0]["lemma"], "理事長");
    assert_eq!(body["rawTokens"][0]["lemma"], "理事");
    assert_eq!(body["rawTokens"][1]["lemma"], "長");
    write_sidecar(
        &env,
        "target-compound",
        Some("ja"),
        &[(0, "理事長", 0, 1000)],
    );
    let (status, body) =
        send(&env, get("/v2/episodes/target-compound/annotated")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lines"][0]["tokens"][0]["lemma"], "理事長");
    assert_eq!(body["lines"][0]["tokens"][0]["parts"][0]["lemma"], "理事");
}

// ── POST /v2/audio/fragment (the Drive migration's remuxer) ──────────────

async fn post_fragment(env: &TestEnv, bytes: Vec<u8>) -> (StatusCode, Vec<u8>) {
    let req = Request::builder()
        .method("POST")
        .uri("/v2/audio/fragment")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "audio/mp4")
        .body(Body::from(bytes))
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    (
        status,
        res.into_body().collect().await.unwrap().to_bytes().to_vec(),
    )
}

// The webview calls this route with its OWN fetch (the Tauri HTTP plugin
// sends a body as a JSON array of numbers, which froze it on a whole
// episode), so this route alone answers CORS — for the webview's origins only.

/// Already indexed, so the route returns it untouched: no ffmpeg needed.
const INDEXED_MP4: &[u8] = b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\
    \x00\x00\x00\x08sidx\x00\x00\x00\x08moof";

async fn fragment_request(
    env: &TestEnv,
    method: &str,
    origin: &str,
    token: Option<&str>,
) -> axum::response::Response {
    let mut req = Request::builder()
        .method(method)
        .uri("/v2/audio/fragment")
        .header(header::ORIGIN, origin);
    if method == "OPTIONS" {
        req = req
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "authorization,content-type",
            );
    } else {
        req = req.header(header::CONTENT_TYPE, "audio/mp4");
    }
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let body = if method == "POST" {
        Body::from(INDEXED_MP4.to_vec())
    } else {
        Body::empty()
    };
    build_router(env.state.clone())
        .oneshot(req.body(body).unwrap())
        .await
        .unwrap()
}

fn allowed_origin(res: &axum::response::Response) -> Option<String> {
    res.headers()
        .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        .map(|v| v.to_str().unwrap().to_string())
}

#[tokio::test]
async fn audio_fragment_answers_the_webviews_preflight_without_a_token() {
    // A preflight carries no token. Behind auth it was refused before CORS
    // could answer it, and the webview's fetch failed before sending a byte.
    let env = test_env();
    for origin in crate::WEBVIEW_ORIGINS {
        let res = fragment_request(&env, "OPTIONS", origin, None).await;
        assert!(res.status().is_success(), "{origin}: {}", res.status());
        assert_eq!(allowed_origin(&res).as_deref(), Some(origin));
    }
}

#[tokio::test]
async fn audio_fragment_grants_no_other_origin() {
    // Any web page in a browser on this machine can reach localhost. CORS is
    // what stops it reading the response, so it must name only the webview.
    let env = test_env();
    for origin in ["https://evil.example", "http://localhost:5173", "null"] {
        let pre = fragment_request(&env, "OPTIONS", origin, None).await;
        assert_eq!(allowed_origin(&pre), None, "{origin} preflight");
        let post = fragment_request(&env, "POST", origin, Some(TOKEN)).await;
        assert_eq!(allowed_origin(&post), None, "{origin} response");
    }
}

#[tokio::test]
async fn audio_fragment_still_requires_the_token_from_the_webview() {
    // CORS is not auth: an allowed origin without the token is still refused.
    let env = test_env();
    let res = fragment_request(&env, "POST", "tauri://localhost", None).await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let res =
        fragment_request(&env, "POST", "tauri://localhost", Some(TOKEN)).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(allowed_origin(&res).as_deref(), Some("tauri://localhost"));
    let body = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], INDEXED_MP4, "indexed input comes back untouched");
}

#[tokio::test]
async fn cors_stays_off_every_other_route() {
    // Only the route that carries whole episodes needed it.
    let env = test_env();
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/v2/episodes")
        .header(header::ORIGIN, "tauri://localhost")
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(req).await.unwrap();
    assert_eq!(allowed_origin(&res), None);
}

#[tokio::test]
async fn audio_fragment_indexes_old_fragmented_input_and_keeps_indexed_input() {
    if !ffmpeg_available() {
        eprintln!("skipping audio_fragment route test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.m4a");
    let status = crate::proc::tool("ffmpeg")
        .args([
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=f=440:d=6",
        ])
        .args([
            "-c:a",
            "aac",
            "-movflags",
            "+cmaf",
            "-frag_duration",
            "2000000",
        ])
        .arg(&old)
        .status()
        .unwrap();
    assert!(status.success());
    let old_bytes = std::fs::read(&old).unwrap();
    assert!(
        condense::is_fragmented_mp4(&old_bytes)
            && !condense::is_indexed_fragmented_mp4(&old_bytes)
    );

    // The pre-0.76.6 format is no longer "already done": it gains the index.
    let (status, indexed) = post_fragment(&env, old_bytes.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(condense::is_indexed_fragmented_mp4(&indexed));

    // The current format comes back byte-for-byte: retries stay free.
    let (status, again) = post_fragment(&env, indexed.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again, indexed);
}

#[tokio::test]
async fn reading_tools_require_verified_owner_and_isolate_jobs() {
    let env = test_env();
    provision_owner(&env, "reader-one").await;
    let jwt = auth_jwt::test_keys::token("reader-one");
    assert_eq!(
        send(&env, get("/v2/reading/tools")).await.0,
        StatusCode::FORBIDDEN
    );
    let (status, body) = send(&env, get_split("/v2/reading/tools", &jwt)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["alignment"], false);
    let id = uuid::Uuid::new_v4().to_string();
    let owner = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, b"reader-one");
    let dir = env
        .state
        .config
        .library_dir
        .join(".reading-tools/jobs")
        .join(owner.to_string())
        .join(&id);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("status.json"), r#"{"state":"done"}"#).unwrap();
    std::fs::write(
        dir.join("result.json"),
        r#"{"sentences":[{"text":"private text"}],"aligned":0,"total":1}"#,
    )
    .unwrap();
    let path = format!("/v2/reading/align/{id}");
    assert_eq!(
        send(&env, get_split(&path, &jwt)).await.1["result"]["sentences"][0]
            ["text"],
        "private text"
    );
    provision_owner(&env, "reader-two").await;
    let second = auth_jwt::test_keys::token("reader-two");
    assert_eq!(
        send(&env, get_split(&path, &second)).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(&env, get_split(&path, &jwt)).await.0,
        StatusCode::FORBIDDEN
    );
    let bad = serde_json::json!({
        "episodeId":"reading:bad",
        "lineText":"猫。",
        "term":"猫",
        "deck":"savi",
        "cardType":"word",
        "audioBase64":"eA=="
    });
    assert_eq!(
        send(&env, post_json_split("/v2/reading/anki", &second, bad))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn reading_anki_reconciles_saved_note_after_uncertain_response() {
    use serde_json::{json, Value};
    #[derive(Default)]
    struct Fake {
        requests: Vec<Value>,
        saved: bool,
    }
    let observed = Arc::new(Mutex::new(Fake::default()));
    let stub = axum::Router::new()
        .route(
            "/",
            axum::routing::post(
                |axum::extract::State(state): axum::extract::State<
                    Arc<Mutex<Fake>>,
                >,
                 axum::Json(body): axum::Json<Value>| async move {
                    let mut state = state.lock().unwrap();
                    state.requests.push(body.clone());
                    let result = match body["action"].as_str().unwrap() {
                        "findNotes" => {
                            if state.saved {
                                json!([77])
                            } else {
                                json!([])
                            }
                        }
                        "modelNames" => json!([]),
                        "createModel" => json!({}),
                        "createDeck" => json!(1),
                        "storeMediaFile" => body["params"]["filename"].clone(),
                        "addNote" => {
                            state.saved = true;
                            return axum::Json(json!({
                            "result":null,
                            "error":"Response lost after note was saved"
                            }));
                        }
                        other => panic!("unexpected Anki operation {other}"),
                    };
                    axum::Json(json!({"result":result,"error":null}))
                },
            ),
        )
        .with_state(observed.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        axum::serve(listener, stub).await.unwrap();
    });
    let mut env = test_env();
    Arc::get_mut(&mut env.state).unwrap().config.anki_url = url;
    provision_owner(&env, "reading-export").await;
    let jwt = auth_jwt::test_keys::token("reading-export");
    let mut wav = vec![0u8; 44];
    wav[0..4].copy_from_slice(b"RIFF");
    wav[8..12].copy_from_slice(b"WAVE");
    use base64::Engine;
    let body = json!({
        "episodeId":"reading:11111111-1111-4111-8111-111111111111:0",
        "lineText":"猫。",
        "term":"猫",
        "deck":"Reading",
        "cardType":"word",
        "audioBase64":base64::engine::general_purpose::STANDARD.encode(wav)
    });
    let (status, result) = send(
        &env,
        post_json_split("/v2/reading/anki", &jwt, body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["noteId"], 77);
    let (_, again) =
        send(&env, post_json_split("/v2/reading/anki", &jwt, body)).await;
    assert_eq!(again["alreadyExported"], true);
    let state = observed.lock().unwrap();
    let adds = state
        .requests
        .iter()
        .filter(|r| r["action"] == "addNote")
        .collect::<Vec<_>>();
    assert_eq!(adds.len(), 1);
    let fields = &adds[0]["params"]["note"]["fields"];
    assert!(!fields["Front"].as_str().unwrap().contains("[sound:"));
    assert!(fields["Back"]
        .as_str()
        .unwrap()
        .contains("[sound:savi_reading_"));
    server.abort();
}
