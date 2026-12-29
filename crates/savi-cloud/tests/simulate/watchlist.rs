use super::fixtures::{
    app, app_with_meta, lemma_counts, req, seed_casa, send, simulate_body,
};
use super::*;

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
