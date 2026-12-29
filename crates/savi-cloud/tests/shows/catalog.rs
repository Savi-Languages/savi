use super::fixtures::{
    app_full, app_with_subs, get, hit, inert_subs, meta_with_dark, send,
};
use super::*;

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
