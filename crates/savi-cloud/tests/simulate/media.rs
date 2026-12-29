use super::fixtures::{
    app, app_with_meta, lemma_counts, req, send, simulate_body,
};
use super::*;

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
