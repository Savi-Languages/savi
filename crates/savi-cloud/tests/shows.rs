//! Show-selector provider routes (SV-30): TMDB search/season metadata and
//! per-episode subtitle fetch/parse, over the in-memory store with fake
//! providers. The real Spanish analyzer does the lemmatization.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::opensubs::{FakeOpenSubtitles, FakeOutcome, SubtitleProvider};
use savi_cloud::posters::{FakePosters, PosterMatch, PosterState};
use savi_cloud::shows::{
    EpisodeMeta, FakeShowMeta, MediaMetaState, MovieDetail, ShowDetail, ShowHit,
};
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};

fn app_full(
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

fn app_with_subs(subs: Arc<dyn SubtitleProvider>) -> axum::Router {
    app_full(None, subs, None)
}

async fn send(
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

fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .body(Body::empty())
        .unwrap()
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

fn hit(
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

fn meta_with_dark() -> Arc<MediaMetaState> {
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

fn meta_with_pan() -> Arc<MediaMetaState> {
    let fake = FakeShowMeta::new()
        .with_movie_hits(
            "pan",
            vec![hit(1417, "Pan's Labyrinth", 2006, Some("/pan.jpg"))],
        )
        .with_movie(pan_detail());
    MediaMetaState::from_parts("tok", Arc::new(fake))
}

const SRT: &str = "1\n00:00:01,000 --> 00:00:03,000\nHablamos del castillo\n\n\
                   2\n00:00:05,000 --> 00:00:06,500\nEl castillo es enorme\n";

fn inert_subs() -> Arc<dyn SubtitleProvider> {
    Arc::new(FakeOpenSubtitles::new())
}

// ── TMDB metadata ────────────────────────────────────────────────────────

#[tokio::test]
async fn shows_routes_require_auth() {
    let app = app_full(Some(meta_with_dark()), inert_subs(), None);
    let res = app
        .oneshot(
            Request::builder()
                .uri("/v2/shows/search?query=dark")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn search_answers_501_without_tmdb() {
    let (status, _) = send(
        &app_with_subs(inert_subs()),
        get("/v2/shows/search?query=dark"),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn search_returns_capped_hits_with_cdn_poster_urls() {
    let many: Vec<ShowHit> = (0..12)
        .map(|i| hit(i, &format!("Dark {i}"), 2017, None))
        .collect();
    let fake = FakeShowMeta::new().with_hits("dark", {
        let mut v = vec![hit(70523, "Dark", 2017, Some("/dark.jpg"))];
        v.extend(many);
        v
    });
    let app = app_full(
        Some(MediaMetaState::from_parts("tok", Arc::new(fake))),
        inert_subs(),
        None,
    );

    let (status, body) = send(&app, get("/v2/shows/search?query=dark")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let results = body["results"].as_array().unwrap();
    assert_eq!(results.len(), 10, "capped at 10");
    assert_eq!(results[0]["tmdbId"], 70523);
    assert_eq!(results[0]["title"], "Dark");
    assert_eq!(results[0]["year"], 2017);
    assert_eq!(
        results[0]["posterUrl"],
        "https://image.tmdb.org/t/p/w500/dark.jpg"
    );

    let (status, _) = send(&app, get("/v2/shows/search?query=")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "blank query");
}

#[tokio::test]
async fn season_combines_show_detail_and_episode_runtimes() {
    let app = app_full(Some(meta_with_dark()), inert_subs(), None);
    let (status, body) = send(&app, get("/v2/shows/70523/season/1")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["show"]["tmdbId"], 70523);
    assert_eq!(body["show"]["rating"], 8.4);
    assert_eq!(body["show"]["genres"], json!(["Drama", "Sci-Fi & Fantasy"]));
    assert_eq!(body["show"]["seasonCount"], 3);
    assert_eq!(body["show"]["aliases"], json!(["Dark Alias"]));
    assert_eq!(body["show"]["seasons"], json!([]));
    assert!(body["season"]["episodes"][0]["airDate"].is_null());
    assert_eq!(
        body["season"]["episodes"][0]["overview"],
        "Catalog description"
    );
    assert_eq!(
        body["show"]["posterUrl"],
        "https://image.tmdb.org/t/p/w500/dark.jpg"
    );
    let episodes = body["season"]["episodes"].as_array().unwrap();
    assert_eq!(episodes.len(), 2);
    assert_eq!(episodes[0]["episodeNumber"], 1);
    assert_eq!(episodes[0]["runtimeMinutes"], 51.0);
    assert!(
        episodes[1]["runtimeMinutes"].is_null(),
        "TMDB often omits runtime"
    );
}

#[tokio::test]
async fn season_of_unknown_show_is_404() {
    let app = app_full(Some(meta_with_dark()), inert_subs(), None);
    let (status, _) = send(&app, get("/v2/shows/999/season/1")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ── episode subtitles ────────────────────────────────────────────────────

fn fetch_body() -> serde_json::Value {
    json!({ "lang": "es",
         "tmdbId": 70523,
         "seasonNumber": 1,
         "episodeNumber": 3 })
}

async fn add_key(app: &axum::Router, key: &str) {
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

#[tokio::test]
async fn episode_subtitles_without_a_key_is_412() {
    let app = app_with_subs(inert_subs());
    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED, "body: {body}");
}

#[tokio::test]
async fn episode_subtitles_not_found_is_404() {
    // nothing scripted = no subtitles
    let subs = Arc::new(FakeOpenSubtitles::new());
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn episode_subtitles_processes_spanish_cues() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Content(SRT.into()),
    ));
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["episodeNumber"], 3);
    assert_eq!(
        body["source"], "opensubtitles",
        "provenance travels with the payload"
    );
    assert_eq!(
        body["tokenCount"], 7,
        "raw whitespace tokens, function words included"
    );
    assert_eq!(body["speakingMs"], 3500, "cue durations, silences excluded");
    assert_eq!(body["cueCount"], 2);
    let counts: Vec<(String, u64)> = body["lemmaCounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            (
                c["lemma"].as_str().unwrap().to_string(),
                c["count"].as_u64().unwrap(),
            )
        })
        .collect();
    assert!(
        counts.iter().any(|(l, n)| l == "castillo" && *n == 2),
        "castillo appears twice: {counts:?}"
    );
}

#[tokio::test]
async fn episode_subtitles_rotates_to_the_next_key_on_quota() {
    let subs = Arc::new(
        FakeOpenSubtitles::new()
            .with_episode(70523, 1, 3, FakeOutcome::Content(SRT.into()))
            .with_quota_key("key1"),
    );
    let app = app_with_subs(subs.clone());
    add_key(&app, "key1").await;
    add_key(&app, "key2").await;

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let keys_tried: Vec<String> =
        subs.calls().into_iter().map(|(k, _)| k).collect();
    assert_eq!(
        keys_tried,
        vec!["key1".to_string(), "key2".to_string()],
        "oldest first, rotated"
    );

    // The exhausted key is marked until the next UTC midnight.
    let (_, listed) = send(&app, get("/v2/api-keys")).await;
    let keys = listed["keys"].as_array().unwrap();
    let k1 = keys.iter().find(|k| k["key"] == "key1").unwrap();
    let k2 = keys.iter().find(|k| k["key"] == "key2").unwrap();
    assert!(
        k1["exhaustedUntilMs"].as_i64().unwrap() > 0,
        "key1 marked: {k1}"
    );
    assert_eq!(k2["exhaustedUntilMs"], 0, "key2 untouched: {k2}");
}

#[tokio::test]
async fn episode_subtitles_answers_429_when_every_key_is_exhausted() {
    let subs = Arc::new(
        FakeOpenSubtitles::new()
            .with_episode(70523, 1, 3, FakeOutcome::Content(SRT.into()))
            .with_quota_key("key1"),
    );
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "body: {body}");

    // And the next call short-circuits on the stored exhaustion (no retry
    // before the reset instant).
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn episode_subtitles_upstream_failure_is_502_and_never_marks_the_key() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Fail("boom".into()),
    ));
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);

    let (_, listed) = send(&app, get("/v2/api-keys")).await;
    assert_eq!(
        listed["keys"][0]["exhaustedUntilMs"], 0,
        "a blip must not burn the key: {listed}"
    );
}

#[tokio::test]
async fn episode_subtitles_unknown_language_is_501() {
    let app = app_with_subs(inert_subs());
    add_key(&app, "key1").await;
    let body = json!({ "lang": "xx",
         "tmdbId": 70523,
         "seasonNumber": 1,
         "episodeNumber": 3 });
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", body)).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

// ── uploaded subtitles ───────────────────────────────────────────────────

#[tokio::test]
async fn parse_subtitles_processes_an_uploaded_file() {
    let app = app_with_subs(inert_subs());
    let body = json!({ "lang": "es",
         "episodeNumber": 5,
         "fileName": "ep5.srt",
         "content": SRT });
    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["episodeNumber"], 5);
    assert_eq!(payload["tokenCount"], 7);
    assert_eq!(payload["subtitleFileName"], "ep5.srt");
}

#[tokio::test]
async fn parse_subtitles_scrubs_cc_noise_and_tallies_capitalization() {
    // Closed-caption furniture — bracketed sound descriptions, bracketed
    // speaker attributions, ALL-CAPS speaker labels — is not dialogue and
    // must not enter the corpus. Real words keep a mid-cue capitalization
    // tally so the simulation can spot character names it never met before.
    let app = app_with_subs(inert_subs());
    let srt =
        "1\n00:00:01,000 --> 00:00:03,000\n[risas] LUPE: Hola, Lupe canta\n\n\
               2\n00:00:05,000 --> 00:00:06,500\n(SUSPIRA) Vamos con Lupe\n";
    let body = json!({ "lang": "es",
         "episodeNumber": 1,
         "fileName": "e1.srt",
         "content": srt });
    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");

    let lemmas: Vec<&str> = payload["lemmaCounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["lemma"].as_str().unwrap())
        .collect();
    assert!(
        !lemmas.contains(&"risa"),
        "[risas] is an annotation, not dialogue: {lemmas:?}"
    );
    assert!(!lemmas.contains(&"suspirar"), "(SUSPIRA) too: {lemmas:?}");
    assert!(
        lemmas.contains(&"cantar"),
        "the actual dialogue survives: {lemmas:?}"
    );

    let lupe = payload["lemmaCounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["lemma"] == "lupe")
        .expect("lupe spoken twice in dialogue");
    // Both dialogue occurrences sit mid-cue and capitalized — the shape of a
    // name. (The LUPE: label was scrubbed and never counted.)
    assert_eq!(lupe["count"], 2, "{lupe}");
    assert_eq!(lupe["midCueCount"], 2, "{lupe}");
    assert_eq!(lupe["midCueUpper"], 2, "{lupe}");

    // tokenCount counts the SCRUBBED text: cue 1 'Hola, Lupe canta' (3) +
    // cue 2 'Vamos con Lupe' (3).
    assert_eq!(payload["tokenCount"], 6, "{payload}");
}

#[tokio::test]
async fn parse_subtitles_rejects_garbage_and_empty_files() {
    let app = app_with_subs(inert_subs());
    for content in [
        "1\n00:00:oops --> 00:00:02,000\nBad\n",
        "",
        "just some prose\n",
    ] {
        let body = json!({ "lang": "es",
             "episodeNumber": 1,
             "fileName": "x.srt",
             "content": content });
        let (status, res) =
            send(&app, post("/v2/shows/parse-subtitles", body)).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "content {content:?} → {res}"
        );
    }
}

// ── subtitle upload cache ────────────────────────────────────────────────
//
// Uploads carrying their episode identity (tmdbId + seasonNumber) are cached
// raw, per user, and answer episode-subtitles BEFORE OpenSubtitles is tried —
// a re-run never re-prompts for a file already provided and never spends
// quota on it. OpenSubtitles downloads themselves stay uncached (decided in
// the SV-30 plan; key rotation is the quota mitigation).

fn post_as(user: &str, uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// An upload for the same episode `fetch_body()` asks for.
fn upload_body(content: &str) -> serde_json::Value {
    json!({
        "lang": "es",
             "episodeNumber": 3,
             "fileName": "ep3.srt",
             "content": content,
        "tmdbId": 70523, "seasonNumber": 1
    })
}

#[tokio::test]
async fn uploaded_subtitles_are_cached_and_served_without_any_key() {
    let subs = Arc::new(FakeOpenSubtitles::new());
    let app = app_with_subs(subs.clone());

    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", upload_body(SRT))).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["source"], "upload");

    // A re-run re-requests the episode: the cached upload answers even with
    // no OpenSubtitles key configured (no 412), and the provider is never hit.
    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["source"], "upload");
    assert_eq!(body["tokenCount"], 7);
    assert_eq!(body["subtitleFileName"], "ep3.srt");
    assert!(
        subs.calls().is_empty(),
        "a cache hit must not touch OpenSubtitles"
    );
}

#[tokio::test]
async fn cached_upload_wins_over_a_configured_key() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Content(SRT.into()),
    ));
    let app = app_with_subs(subs.clone());
    add_key(&app, "key1").await;
    let user_file = "1\n00:00:01,000 --> 00:00:02,000\nHola\n";
    let (status, _) = send(
        &app,
        post("/v2/shows/parse-subtitles", upload_body(user_file)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["source"], "upload");
    assert_eq!(
        body["tokenCount"], 1,
        "the user's file answers, not the provider's"
    );
    assert!(subs.calls().is_empty(), "upload-first: quota untouched");
}

#[tokio::test]
async fn reupload_replaces_the_cached_file() {
    let app = app_with_subs(inert_subs());
    send(&app, post("/v2/shows/parse-subtitles", upload_body(SRT))).await;

    let fixed = "1\n00:00:01,000 --> 00:00:02,000\nHola mundo\n";
    let mut body = upload_body(fixed);
    body["fileName"] = json!("ep3-fixed.srt");
    let (status, _) = send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, fetched) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(
        fetched["tokenCount"], 2,
        "the replacement answers: {fetched}"
    );
    assert_eq!(fetched["subtitleFileName"], "ep3-fixed.srt");
}

#[tokio::test]
async fn cached_uploads_are_scoped_to_user_and_episode_identity() {
    let app = app_with_subs(inert_subs());
    send(&app, post("/v2/shows/parse-subtitles", upload_body(SRT))).await;

    // Another user shares nothing — with no key and no cache of their own,
    // the same request answers 412.
    let (status, _) = send(
        &app,
        post_as("mallory", "/v2/shows/episode-subtitles", fetch_body()),
    )
    .await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED, "cache is per-user");

    // A different episode of the same season is a miss too.
    let mut other_ep = fetch_body();
    other_ep["episodeNumber"] = json!(4);
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", other_ep)).await;
    assert_eq!(
        status,
        StatusCode::PRECONDITION_FAILED,
        "identity includes the episode"
    );
}

#[tokio::test]
async fn upload_without_show_identity_parses_but_caches_nothing() {
    let app = app_with_subs(inert_subs());
    // The pre-cache contract (no tmdbId/seasonNumber) still parses fine…
    let body = json!({ "lang": "es",
         "episodeNumber": 3,
         "fileName": "ep3.srt",
         "content": SRT });
    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["source"], "upload");
    assert_eq!(payload["tokenCount"], 7);

    // …but nothing was stored to serve later.
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED);
}

// ── /v2/media/* namespace (SV-48) ───────────────────────────────────────

#[tokio::test]
async fn movie_search_and_detail_are_served() {
    let app = app_full(Some(meta_with_pan()), inert_subs(), None);

    let (status, body) =
        send(&app, get("/v2/media/search?q=pan&type=movie")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["results"][0]["title"], "Pan's Labyrinth");
    assert_eq!(body["results"][0]["tmdbId"], 1417);

    let (status, body) = send(&app, get("/v2/media/movie/1417")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["runtimeMinutes"], 118.0);
    assert_eq!(body["title"], "Pan's Labyrinth");
    assert_eq!(body["rating"], 7.7);
    assert_eq!(body["genres"], json!(["Drama", "Fantasy", "War"]));
}

#[tokio::test]
async fn media_search_requires_a_type() {
    let app = app_full(Some(meta_with_pan()), inert_subs(), None);
    let (status, res) = send(&app, get("/v2/media/search?q=pan")).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "missing `type` query param: {res}"
    );

    let (status, res) =
        send(&app, get("/v2/media/search?q=pan&type=documentary")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "unknown type: {res}");
}

#[tokio::test]
async fn media_search_type_tv_behaves_like_the_legacy_route() {
    let app = app_full(Some(meta_with_dark()), inert_subs(), None);
    let (status, body) =
        send(&app, get("/v2/media/search?q=dark&type=tv")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["results"][0]["title"], "Dark");
    assert_eq!(body["results"][0]["tmdbId"], 70523);
}

#[tokio::test]
async fn movie_of_unknown_id_is_404() {
    let app = app_full(Some(meta_with_pan()), inert_subs(), None);
    let (status, _) = send(&app, get("/v2/media/movie/999")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn media_tv_season_is_the_same_route_as_the_legacy_one() {
    let app = app_full(Some(meta_with_dark()), inert_subs(), None);
    let (status, body) = send(&app, get("/v2/media/tv/70523/season/1")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["show"]["tmdbId"], 70523);
    assert_eq!(body["season"]["episodes"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_film_fetches_subtitles_without_a_season() {
    let subs = Arc::new(
        FakeOpenSubtitles::new()
            .with_movie(1417, FakeOutcome::Content(SRT.into())),
    );
    let app = app_full(Some(meta_with_pan()), subs.clone(), None);
    add_key(&app, "key1").await;

    let body = json!({ "lang": "es", "mediaType": "movie", "tmdbId": 1417 });
    let (status, res) = send(&app, post("/v2/media/subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {res}");
    assert!(res["tokenCount"].as_u64().unwrap() > 0);
    assert_eq!(
        res["episodeNumber"], 1,
        "a film reports episodeNumber 1 (the one-element convention)"
    );

    // The Movie arm reached the provider — no season/episode identity at all.
    let calls = subs.calls();
    assert_eq!(calls.len(), 1);
    assert!(matches!(&calls[0].1,
             savi_cloud::opensubs::SubtitleQuery::Movie { tmdb_id,
             .. } if *tmdb_id == 1417));
}

#[tokio::test]
async fn media_subtitles_without_a_key_is_412_for_a_film_too() {
    let app = app_with_subs(inert_subs());
    let body = json!({ "lang": "es", "mediaType": "movie", "tmdbId": 1417 });
    let (status, res) = send(&app, post("/v2/media/subtitles", body)).await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED, "body: {res}");
}

#[tokio::test]
async fn media_subtitles_tv_without_season_or_episode_is_400() {
    let app = app_with_subs(inert_subs());
    let body = json!({ "lang": "es", "mediaType": "tv", "tmdbId": 70523 });
    let (status, res) = send(&app, post("/v2/media/subtitles", body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {res}");
}

#[tokio::test]
async fn media_subtitles_unknown_media_type_is_400() {
    let app = app_with_subs(inert_subs());
    let body = json!({ "lang": "es", "mediaType": "documentary", "tmdbId": 1 });
    let (status, res) = send(&app, post("/v2/media/subtitles", body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {res}");
}

#[tokio::test]
async fn media_subtitles_tv_shape_behaves_like_the_legacy_episode_route() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Content(SRT.into()),
    ));
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let body = json!({
        "lang": "es",
             "mediaType": "tv",
             "tmdbId": 70523,
             "seasonNumber": 1,
         "episodeNumber": 3
    });
    let (status, res) = send(&app, post("/v2/media/subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {res}");
    assert_eq!(res["episodeNumber"], 3);
    assert_eq!(res["tokenCount"], 7);
}

#[tokio::test]
async fn media_parse_subtitles_is_the_same_route_as_the_legacy_one() {
    let app = app_with_subs(inert_subs());
    let body = json!({ "lang": "es",
         "episodeNumber": 5,
         "fileName": "ep5.srt",
         "content": SRT });
    let (status, payload) =
        send(&app, post("/v2/media/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["episodeNumber"], 5);
    assert_eq!(payload["tokenCount"], 7);
}

// ── posters tmdbId (dynamic speech-speed threshold dependency) ───────────

#[tokio::test]
async fn poster_response_carries_the_tmdb_id() {
    let posters = PosterState::from_parts(
        "tok",
        Arc::new(FakePosters::new().with_match(
            "Dark",
            PosterMatch {
                title: Some("Dark".into()),
                year: Some(2017),
                poster_path: Some("/dark.jpg".into()),
                backdrop_path: None,
                tmdb_id: 70523,
                kind: "tv",
            },
        )),
    );
    let app = app_full(None, inert_subs(), Some(posters));
    let (status, body) =
        send(&app, get("/v2/posters?showKey=netflix:80209013&title=Dark"))
            .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["tmdbId"], 70523);
}
