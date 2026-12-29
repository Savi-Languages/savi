use super::fixtures::{app, app_with_store, req, send};
use super::*;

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
