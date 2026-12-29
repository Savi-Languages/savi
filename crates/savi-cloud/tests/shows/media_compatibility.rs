use super::fixtures::{
    add_key, app_full, app_with_subs, get, inert_subs, meta_with_dark,
    meta_with_pan, post, send, SRT,
};
use super::*;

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
