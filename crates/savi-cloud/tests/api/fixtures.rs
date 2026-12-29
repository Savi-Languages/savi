use super::*;

pub(super) fn app() -> axum::Router {
    app_with_state().0
}

/// The router plus its state, for tests that assert on the SV-26 projection
/// cache (which hangs off `AppState`, so it must be reachable to be observed).
pub(super) fn app_with_state() -> (axum::Router, Arc<AppState>) {
    app_sharing(Arc::new(InMemoryStore::default()))
}

/// A router over a store someone else owns — for simulating a SECOND instance
/// (a Cloud Run cold start) against the same database: fresh memory, same rows.
pub(super) fn app_sharing(
    store: Arc<dyn savi_cloud::store::Store>,
) -> (axum::Router, Arc<AppState>) {
    let state = Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    (build_router(state.clone()), state)
}

/// A router with a scripted AI transport, so the gloss path actually fills in
/// labels instead of returning decisions only.
pub(super) fn app_with_ai(
    transport: Arc<dyn savi_cloud::ai::LlmTransport>,
) -> axum::Router {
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
        ai: Some(savi_cloud::ai::AiState::from_parts(
            vec![],
            vec!["k".into()],
            transport,
        )),
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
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

pub(super) fn get(uri: &str) -> Request<Body> {
    get_as(uri, "leon")
}

/// A read as somebody else — for asserting that a cache or projection is
/// scoped to its user.
pub(super) fn get_as(uri: &str, user: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .body(Body::empty())
        .unwrap()
}

// A 15-minute bucket boundary in UTC.
pub(super) const T0: i64 = 1_753_189_200_000;

pub(super) fn session(
    id: &str,
    kind: &str,
    started_at_ms: i64,
    engaged_ms: i64,
) -> serde_json::Value {
    serde_json::json!({
        "id": id,
        "kind": kind,
        "lang": "es",
        "source": "watch:netflix:80209013",
        "engagedMs": engaged_ms,
        "startedAtMs": started_at_ms,
        "endedAtMs": started_at_ms + engaged_ms,
        "tzOffsetMin": -180,
        "createdAtMs": started_at_ms + engaged_ms,
    })
}
