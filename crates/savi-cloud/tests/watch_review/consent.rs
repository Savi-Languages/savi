use super::fixtures::{app, item, req};
use super::*;

#[tokio::test]
async fn background_upload_requires_transcript_consent_but_retirement_does_not()
{
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:a";
    req(
        &a,
        user,
        "PUT",
        "/v2/settings/saviBackgroundReview",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let upload = json!({"staged":true,"lines":[item()]});
    assert_eq!(
        req(&a, user, "POST", "/v2/watch-review/prepare", upload.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    req(
        &a,
        user,
        "PUT",
        "/v2/settings/transcriptSync",
        json!({"value":{"enabled":true},"updatedAtMs":2}),
    )
    .await;
    let (status, staged) =
        req(&a, user, "POST", "/v2/watch-review/prepare", upload).await;
    assert_eq!(status, StatusCode::OK);
    req(
        &a,
        user,
        "PUT",
        "/v2/settings/transcriptSync",
        json!({"value":{"enabled":false},"updatedAtMs":3}),
    )
    .await;
    let body = json!({
        "sourceId":"captured:netflix:1",
        "episodeId":"netflix:1",
        "expectedRevision":0,
        "analysisIds":staged["analysisIds"]
    });
    assert_eq!(
        req(&a, user, "PUT", "/v2/watch-review/content", body)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let retired = json!({
        "sourceId":"captured:netflix:1",
        "episodeId":"netflix:1",
        "expectedRevision":0,
        "analysisIds":[],
        "deleted":true
    });
    assert_eq!(
        req(&a, user, "PUT", "/v2/watch-review/content", retired)
            .await
            .0,
        StatusCode::OK
    );
}
