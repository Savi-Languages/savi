use super::fixtures::{app, request};
use super::*;

#[tokio::test]
async fn japanese_lookup_preserves_metadata_and_compound_parts() {
    let router = app();
    let r = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/dict/ja/%E6%97%A5%E6%9C%AC")
                .header("authorization", "Bearer dev:learner-a")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    let word: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(word["term"], "日本");
    assert_eq!(word["metadata"]["kanjiLevels"].as_array().unwrap().len(), 2);
    assert_eq!(word["kanji"].as_array().unwrap().len(), 2);
    for k in word["kanji"].as_array().unwrap() {
        assert!(k.get("story").is_none());
        assert!(k.get("communityStory").is_some());
    }
    let body = serde_json::json!({
        "episodeId":"parts", "lang":"ja",
        "lines":[{"index":3,"text":"理事長選"}]
    });
    let (status, result) = request(router, "/v2/study/episode", body).await;
    assert_eq!(status, 200);
    let first = &result["annotated"]["lines"][0]["tokens"][0];
    assert_eq!(first["text"], "理事長", "{result}");
    assert_eq!(first["parts"][0]["text"], "理事");
    assert_eq!(first["parts"][1]["text"], "長");
}

#[tokio::test]
async fn japanese_card_rejects_explicit_other_language_before_generation() {
    let (status, _) = request(
        app(),
        "/v2/review/card",
        serde_json::json!({"lang":"es",
        "episodeId":"ep",
        "lineText":"Hola",
        "term":"hola",
    "enrich":true}),
    )
    .await;
    assert_eq!(status, 400);
}
