use super::fixtures::{app, book, call, ID};
use super::*;

#[tokio::test]
async fn episode_reading_provenance_preview_and_old_client_progress() {
    let app = app();
    let mut b = book();
    b["source"] = json!({
        "kind":"episode",
        "episodeKey":"capture:ja",
        "episodeId":"Show/2",
        "captureId":"capture",
        "showKey":"netflix:1",
        "showTitle":"Show",
        "transcriptHash":"a".repeat(64),
        "sidecarHash":"b".repeat(64),
        "audioMd5":null,
        "adapterVersion":1,
        "transcriptScope":"raw-track",
        "audioCoverage":"complete"
    });
    b["sentences"][0]["sourceCue"] =
        json!({"index":302,"startMs":8000,"endMs":9500});
    let (status, r) =
        call(&app, "source", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{r}");
    assert_eq!(r["document"]["source"], b["source"]);
    let path = format!("/v2/reading/{ID}");
    let (_, r) = call(
        &app,
        "source",
        "PUT",
        &path,
        json!({
        "expectedVersion":1,
        "progress":{"sentence":0,"startedAtMs":100,"lastReadAtMs":200}
        }),
    )
    .await;
    assert_eq!(r["progress"]["lastReadAtMs"], 200);
    let (status, r) = call(
        &app,
        "source",
        "PUT",
        &path,
        json!({"expectedVersion":2,"progress":{"sentence":0,"audioMs":100}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(r["progress"]["lastReadAtMs"], 200);
    let (_, list) =
        call(&app, "source", "GET", "/v2/reading", Value::Null).await;
    assert_eq!(
        list["capabilities"],
        json!([
            "episode-reading-v1",
            "device-capture-reading-v1",
            "compact-progress-v1"
        ])
    );
    assert_eq!(list["books"][0]["preview"], "猫が歩く。");
    assert_eq!(list["books"][0]["source"], b["source"]);
    assert_eq!(
        call(&app, "other", "GET", &path, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn device_capture_origin_survives_create_list_get_and_progress() {
    let app = app();
    let mut b = book();
    b["origin"] = json!("device-capture");
    let (status, saved) =
        call(&app, "capture", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(saved["document"]["origin"], b["origin"]);
    let path = format!("/v2/reading/{ID}");
    let (_, saved) = call(
        &app,
        "capture",
        "PUT",
        &path,
        json!({"expectedVersion":1,"progress":{"sentence":0}}),
    )
    .await;
    assert_eq!(saved["document"]["origin"], b["origin"]);
    let (_, list) =
        call(&app, "capture", "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["books"][0]["origin"], b["origin"]);
    let (_, fetched) = call(&app, "capture", "GET", &path, Value::Null).await;
    assert_eq!(fetched["document"]["origin"], b["origin"]);
    b["origin"] = json!("unknown");
    assert_eq!(
        call(&app, "invalid", "POST", "/v2/reading", b).await.0,
        StatusCode::BAD_REQUEST
    );
}
