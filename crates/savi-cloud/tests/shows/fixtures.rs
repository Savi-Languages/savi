use super::*;

pub(super) fn app_full(
    media: Option<Arc<MediaMetaState>>,
    subs: Arc<dyn SubtitleProvider>,
    posters: Option<Arc<PosterState>>,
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
        ai: None,
        posters,
        media,
        subs,
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

pub(super) fn app_with_subs(subs: Arc<dyn SubtitleProvider>) -> axum::Router {
    app_full(None, subs, None)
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

pub(super) fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .body(Body::empty())
        .unwrap()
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

pub(super) fn hit(
    tmdb_id: i64,
    title: &str,
    year: i32,
    poster_path: Option<&str>,
) -> ShowHit {
    ShowHit {
        tmdb_id,
        title: title.to_string(),
        year: Some(year),
        poster_path: poster_path.map(str::to_string),
    }
}

fn dark_detail() -> ShowDetail {
    ShowDetail {
        tmdb_id: 70523,
        title: "Dark".into(),
        year: Some(2017),
        poster_path: Some("/dark.jpg".into()),
        rating: Some(8.4),
        genres: vec!["Drama".into(), "Sci-Fi & Fantasy".into()],
        season_count: 3,
        aliases: vec!["Dark Alias".into()],
        seasons: vec![],
    }
}

pub(super) fn meta_with_dark() -> Arc<MediaMetaState> {
    let fake = FakeShowMeta::new()
        .with_hits("dark", vec![hit(70523, "Dark", 2017, Some("/dark.jpg"))])
        .with_show(dark_detail())
        .with_season(
            70523,
            1,
            vec![
                EpisodeMeta {
                    overview: Some("Catalog description".into()),
                    air_date: None,
                    episode_number: 1,
                    name: Some("Secrets".into()),
                    runtime_minutes: Some(51.0),
                },
                EpisodeMeta {
                    overview: Some("Catalog description".into()),
                    air_date: None,
                    episode_number: 2,
                    name: Some("Lies".into()),
                    runtime_minutes: None,
                },
            ],
        );
    MediaMetaState::from_parts("tok", Arc::new(fake))
}

/// A film's detail (SV-48) — Pan's Labyrinth, the same fixture the shows.rs
/// unit tests and the design doc use for TMDB movie payloads.
fn pan_detail() -> MovieDetail {
    MovieDetail {
        tmdb_id: 1417,
        title: "Pan's Labyrinth".into(),
        year: Some(2006),
        poster_path: Some("/pan.jpg".into()),
        rating: Some(7.7),
        genres: vec!["Drama".into(), "Fantasy".into(), "War".into()],
        runtime_minutes: Some(118.0),
    }
}

pub(super) fn meta_with_pan() -> Arc<MediaMetaState> {
    let fake = FakeShowMeta::new()
        .with_movie_hits(
            "pan",
            vec![hit(1417, "Pan's Labyrinth", 2006, Some("/pan.jpg"))],
        )
        .with_movie(pan_detail());
    MediaMetaState::from_parts("tok", Arc::new(fake))
}

pub(super) const SRT: &str =
    "1\n00:00:01,000 --> 00:00:03,000\nHablamos del castillo\n\n\
                   2\n00:00:05,000 --> 00:00:06,500\nEl castillo es enorme\n";

pub(super) fn inert_subs() -> Arc<dyn SubtitleProvider> {
    Arc::new(FakeOpenSubtitles::new())
}

// ── TMDB metadata ────────────────────────────────────────────────────────

pub(super) fn fetch_body() -> serde_json::Value {
    json!({ "lang": "es",
         "tmdbId": 70523,
         "seasonNumber": 1,
         "episodeNumber": 3 })
}

pub(super) async fn add_key(app: &axum::Router, key: &str) {
    let (status, body) = send(
        app,
        post(
            "/v2/api-keys",
            json!({ "provider": "opensubtitles", "key": key }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "add_key: {body}");
}
