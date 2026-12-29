use super::*;

pub(super) const TOKEN: &str = "test-token";

pub(super) struct FakeAnalyzer;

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

pub(super) struct TestEnv {
    pub(super) state: Arc<AppState>,
    // `None` for capture-route envs, whose library lives under a leaked,
    // process-stable base (see `capture_test_env`) so the global
    // `CaptureManager` OnceLock root is never yanked by a TempDir drop.
    pub(super) _library: Option<tempfile::TempDir>,
}

fn make_state(library_dir: PathBuf) -> Arc<AppState> {
    make_state_with_factory(
        library_dir,
        Box::new(|_| Box::new(crate::tap::FakeCaptureSource::new(3))),
    )
}

/// An inert hub for tests: enumerates nothing, spawns nothing.
pub(super) fn inert_hub() -> Arc<crate::tap::hub::TapHub> {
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

pub(super) fn test_env() -> TestEnv {
    TestEnv {
        state: make_state(stable_library_dir("env")),
        _library: None,
    }
}

/// Env for tests that drive `CaptureManager::global()` directly. Identical to
/// [`test_env`] apart from the tap factory — the root-stability question is
/// settled for both by [`stable_library_dir`].
pub(super) fn capture_test_env() -> TestEnv {
    capture_test_env_with_factory(Box::new(|_| {
        Box::new(crate::tap::FakeCaptureSource::new(3))
    }))
}

pub(super) fn capture_test_env_with_factory(
    tap_factory: TapFactory,
) -> TestEnv {
    TestEnv {
        state: make_state_with_factory(
            stable_library_dir("cap-env"),
            tap_factory,
        ),
        _library: None,
    }
}

pub(super) fn write_sidecar(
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

pub(super) async fn send(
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

pub(super) fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap()
}

pub(super) fn post_json(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

// ── Ambient language scope ───────────────────────────────────────────────

/// GET with a JWT bearer instead of the LAN token (the extension's port
/// discovery probes `/v2/health` this way once signed in).
pub(super) fn get_jwt(uri: &str, jwt: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {jwt}"))
        .body(Body::empty())
        .unwrap()
}

/// A GET carrying the LAN token as the bearer plus an account JWT in
/// `X-Savi-Account` — the credential split's normal request shape.
pub(super) fn get_split(uri: &str, account_jwt: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header("x-savi-account", account_jwt)
        .body(Body::empty())
        .unwrap()
}

/// POST variant of [`get_split`].
pub(super) fn post_json_split(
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
pub(super) async fn provision_owner(env: &TestEnv, owner_sub: &str) {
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

pub(super) fn ffmpeg_available() -> bool {
    crate::proc::tool("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub(super) fn delete_req(uri: &str) -> Request<Body> {
    Request::builder()
        .method("DELETE")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap()
}
