use super::fixtures::{app, item, req};
use super::*;

#[tokio::test]
async fn moment_screenshot_is_private_bounded_and_shared_by_targets() {
    let a = app();
    let mut b = item();
    b["screenshotDataUrl"] = "data:image/jpeg;base64,/9j/2Q==".into();
    let (_, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    let id = saved["id"].as_str().unwrap();
    let path = format!("/v2/watch-review/{id}/screenshot");
    assert_eq!(
        req(&a, "Bearer dev:a", "GET", &path, serde_json::Value::Null)
            .await
            .1["dataUrl"],
        b["screenshotDataUrl"]
    );
    assert_eq!(
        req(&a, "Bearer dev:b", "GET", &path, serde_json::Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert!(
        saved.get("screenshotDataUrl").is_none(),
        "List payloads should not embed images"
    );
    let (_, children) = req(
        &a,
        "Bearer dev:a",
        "POST",
        &format!("/v2/watch-review/{id}/targets"),
        serde_json::json!({"targets":[{"quote":"準備","focus":"準備"}]}),
    )
    .await;
    let child = children["items"][0]["id"].as_str().unwrap();
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "GET",
            &format!("/v2/watch-review/{child}/screenshot"),
            serde_json::Value::Null
        )
        .await
        .1["dataUrl"],
        b["screenshotDataUrl"]
    );
    b["screenshotDataUrl"] = "https://example.com/track".into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn untimed_text_never_shares_a_screenshot_with_a_zero_start_cue() {
    let a = app();
    let auth = "Bearer dev:a";
    let path = "/v2/watch-review";
    let image = "data:image/jpeg;base64,/9j/2Q==";
    let mut b = item();
    b["lineStartMs"] = 0.into();
    b["lineEndMs"] = 1500.into();
    b["screenshotDataUrl"] = image.into();
    let (status, timed) = req(&a, auth, "POST", path, b.clone()).await;
    assert_eq!(status, StatusCode::OK);

    b["textTiming"] = "untimed".into();
    b["lineEndMs"] = 0.into();
    assert_eq!(
        req(&a, auth, "POST", path, b.clone()).await.0,
        StatusCode::BAD_REQUEST
    );
    b.as_object_mut().unwrap().remove("screenshotDataUrl");
    let (status, untimed) = req(&a, auth, "POST", path, b).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(timed["id"], untimed["id"]);
    for (row, expected) in [(timed, Some(image)), (untimed, None)] {
        let id = row["id"].as_str().unwrap();
        let url = format!("{path}/{id}/screenshot");
        let (status, data) =
            req(&a, auth, "GET", &url, serde_json::Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(data, serde_json::json!({"dataUrl": expected}));
    }
}
