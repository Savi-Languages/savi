use super::fixtures::{app, get, send};
use super::*;

use savi_cloud::posters::{FakePosters, PosterMatch, PosterState};

fn poster_app(provider: Arc<FakePosters>) -> axum::Router {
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
        posters: Some(PosterState::from_parts("test-token", provider)),
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    build_router(state)
}

fn a_match() -> PosterMatch {
    PosterMatch {
        title: Some("Go! Live Your Way".into()),
        year: Some(2019),
        poster_path: Some("/abc.jpg".into()),
        backdrop_path: Some("/def.jpg".into()),
        tmdb_id: 87654,
        kind: "tv",
    }
}

#[tokio::test]
async fn posters_answer_501_when_no_token_is_configured() {
    // The client falls back to its generated tile on this, which is exactly
    // why the tile was built before the lookup.
    let (status, _) =
        send(&app(), get("/v2/posters?showKey=netflix:1&title=Whatever")).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn posters_return_a_cdn_url_never_bytes() {
    let fake =
        Arc::new(FakePosters::new().with_match("Go! Live Your Way", a_match()));
    let app = poster_app(fake);

    let (status, body) = send(
        &app,
        get(concat!(
            "/v2/posters?showKey=netflix:80209013",
            "&title=Go%21%20Live%20Your%20Way"
        )),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["posterUrl"], "https://image.tmdb.org/t/p/w500/abc.jpg");
    assert_eq!(
        body["backdropUrl"],
        "https://image.tmdb.org/t/p/w500/def.jpg"
    );
    assert_eq!(body["title"], "Go! Live Your Way");
    assert_eq!(body["year"], 2019);
}

#[tokio::test]
async fn a_cached_hit_does_not_query_upstream_again() {
    let fake =
        Arc::new(FakePosters::new().with_match("Go! Live Your Way", a_match()));
    let app = poster_app(fake.clone());
    let uri =
        "/v2/posters?showKey=netflix:80209013&title=Go%21%20Live%20Your%20Way";

    send(&app, get(uri)).await;
    send(&app, get(uri)).await;
    send(&app, get(uri)).await;

    assert_eq!(
        fake.queries().len(),
        1,
        "the grid renders often; TMDB is asked once"
    );
}

#[tokio::test]
async fn a_miss_is_cached_so_an_unmatched_show_stops_re_querying() {
    // Without negative caching, a show TMDB has never heard of would hit the
    // upstream on every render of the grid, forever.
    let fake = Arc::new(FakePosters::new().with_miss("Some Home Video"));
    let app = poster_app(fake.clone());
    let uri = concat!(
        "/v2/posters?showKey=name:some%20home%20video",
        "&title=Some%20Home%20Video"
    );

    let (status, body) = send(&app, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["posterUrl"].is_null());

    send(&app, get(uri)).await;
    assert_eq!(fake.queries().len(), 1);
}

#[tokio::test]
async fn an_upstream_failure_is_not_cached_as_a_miss() {
    // The distinction that matters: caching a transient 500 as a miss would
    // suppress retries for a week over a blip.
    let fake = Arc::new(FakePosters::new().failing(503));
    let app = poster_app(fake.clone());
    let uri =
        "/v2/posters?showKey=netflix:80209013&title=Go%21%20Live%20Your%20Way";

    let (status, body) = send(&app, get(uri)).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "the grid still renders; artwork is optional"
    );
    assert!(body["posterUrl"].is_null());

    send(&app, get(uri)).await;
    assert_eq!(
        fake.queries().len(),
        2,
        "the next render retries rather than serving a cached failure"
    );
}

#[tokio::test]
async fn posters_require_auth_and_reject_a_blank_query() {
    let fake = Arc::new(FakePosters::new());
    let app = poster_app(fake);

    let unauthed = Request::builder()
        .uri("/v2/posters?showKey=netflix:1&title=X")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _) = send(&app, get("/v2/posters?showKey=&title=X")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_cache_is_shared_across_users() {
    // A poster is a fact about the show, so one lookup serves everyone.
    let fake =
        Arc::new(FakePosters::new().with_match("Go! Live Your Way", a_match()));
    let app = poster_app(fake.clone());
    let uri =
        "/v2/posters?showKey=netflix:80209013&title=Go%21%20Live%20Your%20Way";

    send(&app, get(uri)).await;
    let other = Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .body(Body::empty())
        .unwrap();
    let (status, body) = send(&app, other).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["posterUrl"], "https://image.tmdb.org/t/p/w500/abc.jpg");
    assert_eq!(fake.queries().len(), 1);
}

// ── Lexical coverage by frequency band (SV-22) ──────────────────────────────

#[tokio::test]
async fn a_cached_miss_is_retried_when_the_title_improves() {
    // Show names arrive late: a capture can store a sanitized folder before
    // the extension reads the real display name. A miss cached against the bad
    // title kept the show blank for a week; a better title is new information.
    let fake = Arc::new(
        FakePosters::new()
            .with_miss("GO Vive a tu manera")
            .with_match("GO! Vive a tu manera", a_match()),
    );
    let app = poster_app(fake.clone());

    let bad_title = concat!(
        "/v2/posters?showKey=netflix:80209013",
        "&title=GO%20Vive%20a%20tu%20manera"
    );
    let (_, first) = send(&app, get(bad_title)).await;
    assert!(first["posterUrl"].is_null(), "the bad title finds nothing");

    // Same show key, better title → immediate re-lookup, not a 7-day wait.
    let (_, second) = send(
        &app,
        get(concat!(
            "/v2/posters?showKey=netflix:80209013",
            "&title=GO%21%20Vive%20a%20tu%20manera"
        )),
    )
    .await;
    assert_eq!(
        second["posterUrl"],
        "https://image.tmdb.org/t/p/w500/abc.jpg"
    );
    assert_eq!(
        fake.queries().len(),
        2,
        "the improved title was actually searched"
    );

    // And the now-successful row is cached: no third lookup.
    let uri = concat!(
        "/v2/posters?showKey=netflix:80209013",
        "&title=GO%21%20Vive%20a%20tu%20manera"
    );
    send(&app, get(uri)).await;
    assert_eq!(fake.queries().len(), 2);
}

#[tokio::test]
async fn a_cached_miss_is_not_retried_for_the_same_title() {
    // The negative cache still has to work, or every grid render re-queries.
    let fake = Arc::new(FakePosters::new().with_miss("Home Video"));
    let app = poster_app(fake.clone());
    let uri = "/v2/posters?showKey=name:home%20video&title=Home%20Video";
    send(&app, get(uri)).await;
    send(&app, get(uri)).await;
    send(&app, get(uri)).await;
    assert_eq!(fake.queries().len(), 1);
}
