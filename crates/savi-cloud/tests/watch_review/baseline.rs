use super::fixtures::{app, item, req};
use super::*;

#[tokio::test]
async fn savi_owned_vocabulary_blocks_legacy_snapshot_discoveries() {
    let a = app();
    for key in ["saviEpisodeDiscoveries", "saviBackgroundReview"] {
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &format!("/v2/settings/{key}"),
            serde_json::json!({"value":true,"updatedAtMs":1}),
        )
        .await;
    }
    let (_, result) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review/discover",
        serde_json::Value::Null,
    )
    .await;
    assert_eq!(result["enabled"], false);
    let input = serde_json::json!({
        "lang":"ja",
        "episodeId":"test",
        "subtitles":"1\n00:00:01,000 --> 00:00:02,000\n食べました\n",
        "watchedStartsMs":[1000]
    });
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review/discover",
            input
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn one_time_baseline_accepts_realistic_size_and_stops_recurring_anki() {
    use serde_json::json;
    let a = app();
    let records: Vec<_> = (0..1200)
        .map(|n| {
            json!({
                "id":format!("seed:{n}"),
                "forms":[format!("語{n}")],
                "meaning":"x".repeat(2000),
                "source":"confirmed",
                "points":[]
            })
        })
        .collect();
    let body = json!({"records":records});
    let path = "/v2/watch-review/baseline";
    assert_eq!(
        req(&a, "", "PUT", path, body.clone()).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, result) =
        req(&a, "Bearer dev:a", "PUT", path, body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["imported"], true);
    assert_eq!(
        req(&a, "Bearer dev:a", "PUT", path, body).await.1["imported"],
        false
    );
    let snapshot = json!({"lang":"ja","observedAtMs":1,"entries":[]});
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            "/v2/watch-review/knowledge",
            snapshot
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (_, settings) =
        req(&a, "Bearer dev:a", "GET", "/v2/settings", json!(null)).await;
    assert_eq!(
        settings["settings"]["saviVocabularyBootstrapped"]["value"],
        true
    );
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1800.into();
    let (status, result) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        result["error"].as_str().unwrap().contains("paused"),
        "never resume the legacy selector after bootstrap"
    );
}
