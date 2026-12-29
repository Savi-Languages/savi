use super::*;

const DAY_MS: i64 = 86_400_000;

pub(super) fn app() -> axum::Router {
    app_with_store(Arc::new(InMemoryStore::default()))
}

pub(super) fn app_with_store(store: Arc<InMemoryStore>) -> axum::Router {
    let subs: Arc<dyn SubtitleProvider> = Arc::new(FakeOpenSubtitles::new());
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
        subs,
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

/// Same as `app()`, plus a configured `MediaMetaState` — for tests that
/// exercise `/v2/media/*` alongside the existing `/v2/shows/*` alias
/// (SV-48). The simulate/simulations routes don't call TMDB themselves
/// (their payloads arrive pre-processed from the client), but having media
/// configured keeps this app usable for the whole `/v2/media/*` surface
/// without a second builder.
pub(super) fn app_with_meta() -> axum::Router {
    let subs: Arc<dyn SubtitleProvider> = Arc::new(FakeOpenSubtitles::new());
    let media =
        MediaMetaState::from_parts("tok", Arc::new(FakeShowMeta::new()));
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
        ai: None,
        posters: None,
        media: Some(media),
        subs,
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
    let body = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, body)
}

pub(super) fn req(
    method: &str,
    uri: &str,
    user: &str,
    body: Option<serde_json::Value>,
) -> Request<Body> {
    let builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"));
    match body {
        Some(v) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

fn wall_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// One graded review of "casa" (Easy, 20 days ago): initial stability ≈13.8d
/// — mature enough that a single watch exposure at r≈0.86 crosses the 21-day
/// line, but reviews-free decay alone never does. The same arithmetic the
/// savi-core simulate tests verify, driven here through the real ingest.
pub(super) async fn seed_casa(app: &axum::Router, user: &str) {
    let at = wall_now_ms() - 20 * DAY_MS;
    let batch = json!({
        "encounters": [],
        "actions": [],
        "reviews": [{
            "id": format!("r-{user}"), "lang": "es", "lemma": "casa",
            "senseKey": "house", "gloss": "house", "direction": "comprehension",
            "rating": 4, "occurredAtMs": at, "createdAtMs": at
        }]
    });
    let (status, body) =
        send(app, req("POST", "/v2/events", user, Some(batch))).await;
    assert_eq!(status, StatusCode::OK, "seed: {body}");
}

pub(super) fn simulate_body(reviews_per_day: f64) -> serde_json::Value {
    json!({
        "lang": "es", "tmdbId": 70523, "seasonNumber": 1,
        "title": "Dark",
             "posterUrl": "https://image.tmdb.org/t/p/w500/dark.jpg",
        "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"],
        "reviewsPerDay": reviews_per_day, "viewMinutesPerDay": 60.0,
        "watchGlossed": false,
        "episodes": [{
            "episodeNumber": 1, "runtimeMinutes": 45.0,
            "tokenCount": 300, "speakingMs": 120000,
            "lemmaCounts": [{ "lemma": "casa", "count": 1 }]
        }]
    })
}

/// A small realistic lemma-count array for a movie's one-element `episodes`
/// (SV-48) — content doesn't matter to these tests, only that it's non-empty.
pub(super) fn lemma_counts() -> serde_json::Value {
    json!([
        { "lemma": "castillo", "count": 5 },
        { "lemma": "hablar", "count": 3 },
        { "lemma": "oscuridad", "count": 2 }
    ])
}
