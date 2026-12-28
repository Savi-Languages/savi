//! `POST /v2/shows/simulate` + simulations CRUD (SV-30), over the in-memory
//! store. Deck state is seeded through the real event-ingest route, so these
//! are end-to-end: events → fold → simulation → persisted watchlist row.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::opensubs::{FakeOpenSubtitles, SubtitleProvider};
use savi_cloud::shows::{FakeShowMeta, MediaMetaState};
use savi_cloud::store::{InMemoryStore, ShowSimulationRow, SimGainRow, Store};
use savi_cloud::{build_router, AppState};

const DAY_MS: i64 = 86_400_000;

fn app() -> axum::Router {
    app_with_store(Arc::new(InMemoryStore::default()))
}

fn app_with_store(store: Arc<InMemoryStore>) -> axum::Router {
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
fn app_with_meta() -> axum::Router {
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

fn req(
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
async fn seed_casa(app: &axum::Router, user: &str) {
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

fn simulate_body(reviews_per_day: f64) -> serde_json::Value {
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
fn lemma_counts() -> serde_json::Value {
    json!([
        { "lemma": "castillo", "count": 5 },
        { "lemma": "hablar", "count": 3 },
        { "lemma": "oscuridad", "count": 2 }
    ])
}

#[tokio::test]
async fn a_movie_simulation_persists_and_is_served() {
    let app = app_with_meta();
    let mut body = simulate_body(0.0);
    body["mediaType"] = "movie".into();
    body["episodes"] = serde_json::json!([{
        "episodeNumber": 1, "runtimeMinutes": 118.0,
        "tokenCount": 9000,
             "speakingMs": 4_000_000,
         "lemmaCounts": lemma_counts()
    }]);
    body.as_object_mut().unwrap().remove("seasonNumber");

    let (status, detail) =
        send(&app, req("POST", "/v2/media/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(detail["mediaType"], "movie");
    assert!(
        detail["seasonNumber"].is_null(),
        "a film has no season: {detail}"
    );
    assert_eq!(detail["episodeCount"], 1);

    let (status, list) = send(
        &app,
        req("GET", "/v2/media/simulations?lang=es", "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {list}");
    assert_eq!(list["simulations"][0]["mediaType"], "movie");
}

#[tokio::test]
async fn a_tv_media_simulate_request_without_a_season_is_rejected() {
    // The store's season column is nullable now (SV-48) — nothing below the
    // route catches a "tv" request that forgot seasonNumber on its own, so
    // this must be an explicit validation, not an accident of the schema.
    let app = app_with_meta();
    let mut body = simulate_body(0.0);
    body.as_object_mut().unwrap().remove("seasonNumber");
    let (status, res) =
        send(&app, req("POST", "/v2/media/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {res}");
}

#[tokio::test]
async fn a_movie_media_simulate_request_with_more_than_one_episode_is_rejected()
{
    let app = app_with_meta();
    let mut body = simulate_body(0.0);
    body["mediaType"] = "movie".into();
    body.as_object_mut().unwrap().remove("seasonNumber");
    body["episodes"] = serde_json::json!([
        { "episodeNumber": 1,
             "runtimeMinutes": 60.0,
             "tokenCount": 100,
             "speakingMs": 60000,
          "lemmaCounts": lemma_counts() },
        { "episodeNumber": 2,
             "runtimeMinutes": 58.0,
             "tokenCount": 100,
             "speakingMs": 60000,
          "lemmaCounts": lemma_counts() },
    ]);
    let (status, res) =
        send(&app, req("POST", "/v2/media/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {res}");
}

#[tokio::test]
async fn a_movie_media_simulate_request_with_a_season_number_is_rejected() {
    // A `"movie"` mustn't accept `seasonNumber` at all: if it did, the value
    // would flow unchecked into the stored identity
    // (`ShowSimulationRow.season_number`) and the sim seed, so the SAME film
    // posted once with a season and once without would land as TWO
    // watchlist rows instead of one replacing the other — exactly the
    // fork migration 0020's `COALESCE(season_number, -1)` identity index
    // exists to prevent.
    let app = app_with_meta();
    let mut body = simulate_body(0.0);
    body["mediaType"] = "movie".into();
    body["episodes"] = serde_json::json!([{
        "episodeNumber": 1, "runtimeMinutes": 118.0,
        "tokenCount": 9000,
             "speakingMs": 4_000_000,
         "lemmaCounts": lemma_counts()
    }]);
    // seasonNumber is left at simulate_body's default (1) — deliberately not
    // removed, since this test is exactly about a movie request that still
    // carries one.
    let (status, res) =
        send(&app, req("POST", "/v2/media/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {res}");
}

#[tokio::test]
async fn a_movie_simulation_rerun_replaces_the_previous_row_not_forks_it() {
    let app = app_with_meta();
    let movie_body = |reviews_per_day: f64| {
        let mut body = simulate_body(reviews_per_day);
        body["mediaType"] = "movie".into();
        body.as_object_mut().unwrap().remove("seasonNumber");
        body["episodes"] = serde_json::json!([{
            "episodeNumber": 1, "runtimeMinutes": 118.0,
            "tokenCount": 9000,
                 "speakingMs": 4_000_000,
             "lemmaCounts": lemma_counts()
        }]);
        body
    };
    let (status, first) = send(
        &app,
        req("POST", "/v2/media/simulate", "leon", Some(movie_body(0.0))),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {first}");
    let first_id = first["id"].as_str().unwrap().to_string();

    let (status, second) = send(
        &app,
        req("POST", "/v2/media/simulate", "leon", Some(movie_body(20.0))),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {second}");
    let second_id = second["id"].as_str().unwrap().to_string();
    assert_ne!(first_id, second_id, "a re-run mints a new id");

    let (status, list) = send(
        &app,
        req("GET", "/v2/media/simulations?lang=es", "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {list}");
    let sims = list["simulations"].as_array().unwrap();
    assert_eq!(
        sims.len(),
        1,
        "replaced, not forked into a second row: {list}"
    );
    assert_eq!(sims[0]["id"].as_str().unwrap(), second_id);

    let (status, _) = send(
        &app,
        req(
            "GET",
            &format!("/v2/media/simulations/{first_id}"),
            "leon",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "the replaced row is gone");
}

#[tokio::test]
async fn an_unknown_media_type_is_rejected() {
    let app = app_with_meta();
    let mut body = simulate_body(0.0);
    body["mediaType"] = "documentary".into();
    let (status, res) =
        send(&app, req("POST", "/v2/media/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {res}");
}

#[tokio::test]
async fn the_legacy_shows_routes_still_behave_exactly_as_before() {
    let app = app_with_meta();
    let (status, detail) = send(
        &app,
        req(
            "POST",
            "/v2/shows/simulate",
            "leon",
            Some(simulate_body(0.0)),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(
        detail["mediaType"], "tv",
        "the alias must default the media type"
    );
    assert_eq!(detail["seasonNumber"], 1);

    let (status, list) = send(
        &app,
        req("GET", "/v2/shows/simulations?lang=es", "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {list}");
    assert_eq!(list["simulations"][0]["mediaType"], "tv");

    let id = detail["id"].as_str().unwrap().to_string();
    let (status, fetched) = send(
        &app,
        req("GET", &format!("/v2/shows/simulations/{id}"), "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {fetched}");
    assert_eq!(fetched["mediaType"], "tv");

    let (status, ok) = send(
        &app,
        req(
            "DELETE",
            &format!("/v2/shows/simulations/{id}"),
            "leon",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {ok}");
}

#[tokio::test]
async fn simulate_requires_auth() {
    let res = app()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/shows/simulate")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(simulate_body(0.0).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn simulate_validates_its_input() {
    let app = app();
    let mut no_episodes = simulate_body(0.0);
    no_episodes["episodes"] = json!([]);
    let mut zero_view = simulate_body(0.0);
    zero_view["viewMinutesPerDay"] = json!(0.0);
    let mut zero_runtime = simulate_body(0.0);
    zero_runtime["episodes"][0]["runtimeMinutes"] = json!(0.0);
    let mut blank_title = simulate_body(0.0);
    blank_title["title"] = json!("  ");
    for body in [no_episodes, zero_view, zero_runtime, blank_title] {
        let (status, res) = send(
            &app,
            req("POST", "/v2/shows/simulate", "leon", Some(body.clone())),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "accepted {body} → {res}");
    }

    let mut bad_lang = simulate_body(0.0);
    bad_lang["lang"] = json!("xx");
    let (status, _) = send(
        &app,
        req("POST", "/v2/shows/simulate", "leon", Some(bad_lang)),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn simulate_persists_and_serves_the_watchlist() {
    let app = app();
    seed_casa(&app, "leon").await;

    let (status, detail) = send(
        &app,
        req(
            "POST",
            "/v2/shows/simulate",
            "leon",
            Some(simulate_body(0.0)),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    let id = detail["id"].as_str().expect("id").to_string();
    assert_eq!(detail["title"], "Dark");
    assert_eq!(
        detail["gainedCount"], 1,
        "casa crosses 21d only with the show: {detail}"
    );
    let known = detail["knownRatio"].as_f64().unwrap();
    assert!(
        known > 0.5 && known < 1.0,
        "knownRatio ≈ r(20d) ≈ 0.86, got {known}"
    );
    assert_eq!(detail["wordsPerMinute"], 150.0, "300 tokens / 2min speech");
    assert_eq!(detail["totalRuntimeMinutes"], 45.0);
    assert_eq!(detail["simDays"], 1);
    assert_eq!(
        detail["distributionAvailable"], true,
        "Spanish has frequency bands"
    );
    assert_eq!(
        detail["watchGlossed"], false,
        "the parameter is echoed back"
    );
    assert_eq!(detail["seededCount"], 0, "casa was already in the deck");
    let banded: i64 = detail["gainBands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["count"].as_i64().unwrap())
        .sum();
    assert_eq!(
        banded + detail["gainOffList"].as_i64().unwrap(),
        1,
        "every gain lands somewhere"
    );

    // The watchlist read: one summary row, genres included, no distribution.
    let (status, list) = send(
        &app,
        req("GET", "/v2/shows/simulations?lang=es", "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {list}");
    let sims = list["simulations"].as_array().unwrap();
    assert_eq!(sims.len(), 1);
    assert_eq!(sims[0]["id"].as_str().unwrap(), id);
    assert_eq!(sims[0]["genres"], json!(["Drama", "Sci-Fi & Fantasy"]));
    assert_eq!(
        sims[0]["watchGlossed"], false,
        "the list row must carry the glossing choice — it changes how \
             knownRatio reads"
    );
    assert!(
        sims[0].get("gainBands").is_none(),
        "summaries carry no distribution: {list}"
    );

    // The detail read matches what simulate returned.
    let (status, fetched) = send(
        &app,
        req("GET", &format!("/v2/shows/simulations/{id}"), "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["gainedCount"], 1);
    assert_eq!(fetched["distributionAvailable"], true);

    // User isolation.
    let (status, _) = send(
        &app,
        req(
            "GET",
            &format!("/v2/shows/simulations/{id}"),
            "khalifa",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn simulate_rerun_replaces_the_previous_row() {
    let app = app();
    seed_casa(&app, "leon").await;

    let (_, first) = send(
        &app,
        req(
            "POST",
            "/v2/shows/simulate",
            "leon",
            Some(simulate_body(0.0)),
        ),
    )
    .await;
    let first_id = first["id"].as_str().unwrap().to_string();
    let (status, second) = send(
        &app,
        req(
            "POST",
            "/v2/shows/simulate",
            "leon",
            Some(simulate_body(20.0)),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {second}");
    let second_id = second["id"].as_str().unwrap().to_string();
    assert_ne!(first_id, second_id, "a re-run mints a new id");

    let (_, list) = send(
        &app,
        req("GET", "/v2/shows/simulations?lang=es", "leon", None),
    )
    .await;
    assert_eq!(
        list["simulations"].as_array().unwrap().len(),
        1,
        "replaced, not accumulated"
    );
    let (status, _) = send(
        &app,
        req(
            "GET",
            &format!("/v2/shows/simulations/{first_id}"),
            "leon",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "the replaced row is gone");
}

#[tokio::test]
async fn simulate_japanese_serves_frequency_distribution_with_core_metrics() {
    let app = app();
    let body = json!({
        "lang": "ja", "tmdbId": 12345, "seasonNumber": 2,
        "title": "深夜食堂", "posterUrl": null, "rating": null, "genres": [],
        "reviewsPerDay": 10.0, "viewMinutesPerDay": 30.0,
        "episodes": [{
            "episodeNumber": 1, "runtimeMinutes": 24.0,
            "tokenCount": 900, "speakingMs": 300000,
            "lemmaCounts": [{ "lemma": "行く", "count": 3 },
                 { "lemma": "食べる", "count": 5 }]
        }]
    });
    let (status, detail) =
        send(&app, req("POST", "/v2/shows/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(
        detail["distributionAvailable"], true,
        "Japanese has frequency bands: {detail}"
    );
    assert!(
        detail["gainedCount"].as_i64().is_some_and(|n| n > 0),
        "fixture must mature gains: {detail}"
    );
    let banded: i64 = detail["gainBands"]
        .as_array()
        .expect("gain bands")
        .iter()
        .map(|band| band["count"].as_i64().expect("band count"))
        .sum();
    assert_eq!(
        banded, detail["gainedCount"],
        "every common verb gain must be banded: {detail}"
    );
    assert_eq!(
        detail["gainOffList"], 0,
        "common Japanese verbs are not off-list: {detail}"
    );
    assert_eq!(
        detail["seededCount"], 2,
        "both JA lemmas are new to the deck"
    );
    assert_eq!(detail["wordsPerMinute"], 180.0, "900 tokens / 5min speech");
    assert_eq!(
        detail["watchGlossed"], true,
        "glossed watching is the default when omitted"
    );
}

#[tokio::test]
async fn a_japanese_simulation_from_before_frequency_is_rebanded_on_read() {
    let store = Arc::new(InMemoryStore::default());
    store
        .simulation_put(
            "leon",
            ShowSimulationRow {
                id: "legacy-ja".into(),
                lang: "ja".into(),
                tmdb_id: 12345,
                media_type: "tv".into(),
                season_number: Some(2),
                title: "深夜食堂".into(),
                poster_url: None,
                rating: None,
                episode_count: 1,
                total_runtime_minutes: 24.0,
                known_ratio: 0.0,
                gain_per_hour: 5.0,
                gained_count: 2,
                seeded_count: 2,
                words_per_minute: 180.0,
                speaking_ms: 300_000,
                token_count: 900,
                reviews_per_day: 10.0,
                view_minutes_per_day: 30.0,
                watch_glossed: true,
                sim_days: 1,
                created_at_ms: 1,
            },
            &[],
            &[
                SimGainRow {
                    lemma: "行く".into(),
                    end_stability_days: 25.0,
                    band: None,
                    supersense: None,
                },
                SimGainRow {
                    lemma: "食べる".into(),
                    end_stability_days: 25.0,
                    band: None,
                    supersense: None,
                },
            ],
        )
        .await
        .unwrap();

    let app = app_with_store(store);
    let (status, detail) = send(
        &app,
        req("GET", "/v2/shows/simulations/legacy-ja", "leon", None),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(detail["distributionAvailable"], true, "body: {detail}");
    let banded: i64 = detail["gainBands"]
        .as_array()
        .expect("gain bands")
        .iter()
        .map(|band| band["count"].as_i64().expect("band count"))
        .sum();
    assert_eq!(banded, 2, "both legacy gains are re-banded: {detail}");
    assert_eq!(detail["gainOffList"], 0, "body: {detail}");
}

#[tokio::test]
async fn settle_period_matures_seeded_words_under_a_real_review_habit() {
    // The field-reported degenerate case: with any reviews/day > 0, gains
    // came out 0 because new words can't reach 21d stability inside the
    // viewing window. The 60-day settle continuation fixes it — the show
    // seeds the word, the following weeks' reviews mature it, and the
    // counterfactual (which never met it) can't claim it.
    let app = app();
    let body = json!({
        "lang": "es", "tmdbId": 555, "seasonNumber": 1,
        "title": "Nuevo Mundo", "posterUrl": null, "rating": null, "genres": [],
        "reviewsPerDay": 10.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
        "episodes": [{
            "episodeNumber": 1, "runtimeMinutes": 45.0,
            "tokenCount": 500, "speakingMs": 900000,
            "lemmaCounts": [{ "lemma": "oscuridad", "count": 3 }]
        }]
    });
    let (status, detail) =
        send(&app, req("POST", "/v2/shows/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(detail["seededCount"], 1, "oscuridad is new: {detail}");
    assert_eq!(detail["simDays"], 1, "the viewing plan itself is one day");
    assert_eq!(
        detail["gainedCount"], 1,
        "settle reviews mature it: {detail}"
    );
}

#[tokio::test]
async fn corpus_proper_nouns_are_not_seeded_or_gained() {
    // Character names are the shape "capitalized nearly everywhere mid-cue".
    // The deck-history heuristic can't see words never captured, so the
    // simulation must judge them from the corpus's own tally — otherwise a
    // season 'teaches' its own cast list (the absurd off-list gains report).
    let app = app();
    let body = json!({
        "lang": "es", "tmdbId": 777, "seasonNumber": 1,
        "title": "Nombres", "posterUrl": null, "rating": null, "genres": [],
        "reviewsPerDay": 10.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
        "episodes": [{
            "episodeNumber": 1, "runtimeMinutes": 45.0,
            "tokenCount": 500, "speakingMs": 900000,
            "lemmaCounts": [
                { "lemma": "lupe",
                     "count": 12,
                     "midCueCount": 9,
                     "midCueUpper": 9 },
                { "lemma": "oscuridad",
                     "count": 3,
                     "midCueCount": 2,
                     "midCueUpper": 0 },
                // Capitalized mid-cue but only twice — too little evidence.
                { "lemma": "irupé",
                     "count": 2,
                     "midCueCount": 2,
                     "midCueUpper": 2 }
            ]
        }]
    });
    let (status, detail) =
        send(&app, req("POST", "/v2/shows/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(
        detail["seededCount"], 2,
        "lupe is a name, not vocabulary: {detail}"
    );
    assert_eq!(
        detail["gainedCount"], 2,
        "gains follow the same exclusion: {detail}"
    );
}

#[tokio::test]
async fn glossed_and_unglossed_runs_of_one_season_both_appear_on_the_watchlist()
{
    // The comparison the feature exists for: same season, same schedule, the
    // one thing the user can freely choose differing. Both rows must stand.
    let app = app();
    seed_casa(&app, "leon").await;

    let mut glossed = simulate_body(0.0);
    glossed["watchGlossed"] = json!(true);
    let (status, g) = send(
        &app,
        req("POST", "/v2/shows/simulate", "leon", Some(glossed)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {g}");
    let (status, u) = send(
        &app,
        req(
            "POST",
            "/v2/shows/simulate",
            "leon",
            Some(simulate_body(0.0)),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {u}");
    assert_ne!(g["id"], u["id"]);

    let (_, list) = send(
        &app,
        req("GET", "/v2/shows/simulations?lang=es", "leon", None),
    )
    .await;
    let sims = list["simulations"].as_array().unwrap();
    assert_eq!(sims.len(), 2, "both variants listed: {list}");
    let flags: Vec<bool> = sims
        .iter()
        .map(|s| s["watchGlossed"].as_bool().unwrap())
        .collect();
    assert!(
        flags.contains(&true) && flags.contains(&false),
        "one of each: {flags:?}"
    );

    // Re-running the glossed variant replaces only itself.
    let mut reglossed = simulate_body(5.0);
    reglossed["watchGlossed"] = json!(true);
    let (_, g2) = send(
        &app,
        req("POST", "/v2/shows/simulate", "leon", Some(reglossed)),
    )
    .await;
    let (_, list) = send(
        &app,
        req("GET", "/v2/shows/simulations?lang=es", "leon", None),
    )
    .await;
    let sims = list["simulations"].as_array().unwrap();
    assert_eq!(sims.len(), 2, "still two after a re-run: {list}");
    let ids: Vec<&str> =
        sims.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert!(
        ids.contains(&g2["id"].as_str().unwrap()),
        "the new glossed row is there"
    );
    assert!(
        ids.contains(&u["id"].as_str().unwrap()),
        "the unglossed row survived"
    );
    assert!(
        !ids.contains(&g["id"].as_str().unwrap()),
        "the old glossed row was replaced"
    );
}

#[tokio::test]
async fn delete_simulation_removes_the_row() {
    let app = app();
    seed_casa(&app, "leon").await;
    let (_, detail) = send(
        &app,
        req(
            "POST",
            "/v2/shows/simulate",
            "leon",
            Some(simulate_body(0.0)),
        ),
    )
    .await;
    let id = detail["id"].as_str().unwrap().to_string();

    // A foreign user cannot delete it.
    let (status, _) = send(
        &app,
        req(
            "DELETE",
            &format!("/v2/shows/simulations/{id}"),
            "khalifa",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, ok) = send(
        &app,
        req(
            "DELETE",
            &format!("/v2/shows/simulations/{id}"),
            "leon",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {ok}");
    let (_, list) = send(
        &app,
        req("GET", "/v2/shows/simulations?lang=es", "leon", None),
    )
    .await;
    assert!(list["simulations"].as_array().unwrap().is_empty());
    let (status, _) = send(
        &app,
        req(
            "DELETE",
            &format!("/v2/shows/simulations/{id}"),
            "leon",
            None,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "second delete is a 404");
}
