use super::fixtures::{app, request_as};
use super::*;

#[tokio::test]
async fn gzip_negotiation_reduces_large_transcript_responses() {
    let router = app();
    let body = serde_json::json!({"episodeId":"ep",
        "lang":"ja",
        "lines":(0..80).map(|index|serde_json::json!({"index":index,
    "text":"食べました。秩序を守る。"})).collect::<Vec<_>>()})
    .to_string();
    let send = |encoding: &str| {
        Request::builder()
            .method("POST")
            .uri("/v2/study/episode")
            .header("authorization", "Bearer dev:learner-a")
            .header("content-type", "application/json")
            .header("accept-encoding", encoding)
            .body(Body::from(body.clone()))
            .unwrap()
    };
    let plain = router.clone().oneshot(send("identity")).await.unwrap();
    assert_eq!(plain.status(), 200);
    assert!(plain.headers().get("content-encoding").is_none());
    let plain = plain.into_body().collect().await.unwrap().to_bytes();
    let compressed = router.oneshot(send("gzip")).await.unwrap();
    assert_eq!(compressed.status(), 200);
    assert_eq!(compressed.headers()["content-encoding"], "gzip");
    let compressed = compressed.into_body().collect().await.unwrap().to_bytes();
    assert!(compressed.len() < plain.len() / 2);
    let mut decoded = Vec::new();
    std::io::Read::read_to_end(
        &mut flate2::read::GzDecoder::new(compressed.as_ref()),
        &mut decoded,
    )
    .unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&decoded).unwrap(),
        serde_json::from_slice::<serde_json::Value>(&plain).unwrap()
    );
}

#[tokio::test]
async fn escaped_transcripts_obey_both_wire_and_decoded_limits() {
    let router = app();
    let path = "/v2/study/episode";
    let line = " ".repeat(16000);
    let make = |count: u32| {
        let lines = (0..count)
            .map(|i| serde_json::json!({"index":i,"text":line}))
            .collect::<Vec<_>>();
        serde_json::json!({
            "episodeId":"escaped","lang":"es","lines":lines
        })
        .to_string()
        .replace(' ', r"\u0020")
    };
    let raw = make(23);
    assert!(raw.len() > 2 * 1024 * 1024);
    let (status, reply) =
        request_as(router.clone(), path, "learner-a", raw).await;
    assert_eq!(status, 200);
    assert_eq!(reply["annotated"]["lines"].as_array().unwrap().len(), 23);
    for (count, expected) in [(32, 400), (45, 413)] {
        let (status, _) =
            request_as(router.clone(), path, "learner-a", make(count)).await;
        assert_eq!(status, expected);
    }
}

#[tokio::test]
async fn coverage_accepts_an_escaped_list_at_the_decoded_limit() {
    let router = app();
    let url = "/v2/study/coverage";
    let term = serde_json::json!({
        "lemma":"a".repeat(1000), "surface":"a".repeat(1000),
        "reportable":true
    });
    let body = serde_json::json!({"lang":"es","terms":vec![term;250]});
    let raw = body
        .to_string()
        .replace(&"a".repeat(1000), &"\\u0061".repeat(1000));
    assert!(raw.len() > 2 * 1024 * 1024);
    let (code, reply) = request_as(router, url, "learner-a", raw).await;
    assert_eq!(code, 200);
    assert_eq!(reply["labels"].as_array().unwrap().len(), 250);
}
