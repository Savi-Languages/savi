use super::fixtures::{app, app_with, request, request_as};
use super::*;

#[tokio::test]
async fn tokenizer_preserves_whitespace_and_punctuation() {
    let text = "秩序を\n 守る。";
    let (status, body) = request(
        app(),
        "/v2/tokenize",
        serde_json::json!({"lang":"ja","text":text}),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        body["tokens"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["text"].as_str().unwrap())
            .collect::<String>(),
        text
    );
}

#[tokio::test]
async fn episode_analysis_restores_annotations_and_synthesis_without_exposure()
{
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let router = app_with(store.clone(), None);
    let body = serde_json::json!({
        "episodeId":"synced-ep",
        "lang":"ja",
        "lines":[{"index":7,"text":"秩序を 守る。"},{"index":12,"text":"秩序。"}]
    });
    let (status, analysis) =
        request(router.clone(), "/v2/study/episode", body.clone()).await;
    assert_eq!(status, 200, "{analysis}");
    assert_eq!(analysis["annotated"]["lines"][0]["index"], 7);
    let tokens = analysis["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap();
    assert_eq!(
        tokens
            .iter()
            .map(|t| t["text"].as_str().unwrap())
            .collect::<String>(),
        "秩序を 守る。"
    );
    assert!(tokens.iter().any(|t| t["reading"] == "ちつじょ"));
    assert_eq!(analysis["synthesis"]["knownTokens"], 0);
    let words = analysis["synthesis"]["new"].as_array().unwrap();
    let word = words.iter().find(|w| w["lemma"] == "秩序").unwrap();
    assert_eq!(word["occurrences"], 2);
    assert_eq!(word["lineIndexes"], serde_json::json!([7, 12]));
    let streams = store.streams("learner-a", "ja").await.unwrap();
    assert!(streams.0.is_empty());
    assert!(streams.1.is_empty());
    assert_eq!(
        request(
            router.clone(),
            "/v2/words/mark-known",
            serde_json::json!({"lang":"ja","lemma":"秩序"})
        )
        .await
        .0,
        200
    );
    let (_, known) =
        request(router.clone(), "/v2/study/episode", body.clone()).await;
    assert_eq!(known["synthesis"]["knownTokens"], 2);
    assert!(known["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["lemma"] == "秩序" && t["bucket"] == "known"));
    assert!(!known["annotated"]["lines"][0]["flagLemmas"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l == "秩序"));
    let (status, other) = request_as(
        router.clone(),
        "/v2/study/episode",
        "learner-b",
        body.to_string(),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(other["synthesis"]["knownTokens"], 0);
    assert!(other["annotated"]["lines"][0]["flagLemmas"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l == "秩序"));
    let mut regional = body.clone();
    regional["lang"] = "ja-JP".into();
    let (status, regional) =
        request(router.clone(), "/v2/study/episode", regional).await;
    assert_eq!(status, 200, "{regional}");
    assert_eq!(
        regional, known,
        "regional tags must use the same knowledge projection"
    );
    let count = store.streams("learner-a", "ja").await.unwrap();
    assert!(count.0.is_empty());
    assert_eq!(count.1.len(), 1);
    assert!(store.streams("learner-b", "ja").await.unwrap().1.is_empty());
    let (status, _) = request(
        router.clone(),
        "/v2/study/episode",
        serde_json::json!({"episodeId":"ep",
        "lang":"ja",
    "lines":[{"index":1,"text":"x"},{"index":1,"text":"y"}]}),
    )
    .await;
    assert_eq!(status, 400);
    let r = router
        .oneshot(
            Request::builder()
                .uri("/v2/study/episode")
                .method("POST")
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
}

#[tokio::test]
async fn episode_study_keeps_annotation_order_and_sorts_synthesis_indexes() {
    let a = app();
    let path = "/v2/study/episode";
    let body = |lang: &str| {
        serde_json::json!({
            "episodeId": "synthetic",
            "lang": lang,
            "lines": [
                {"index": 12, "text": "秩序。秩序。"},
                {"index": 7, "text": "秩序。"}
            ]
        })
    };
    let (status, result) = request(a.clone(), path, body("ja")).await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["annotated"]["lines"][0]["index"], 12);
    assert_eq!(result["annotated"]["lines"][1]["index"], 7);
    let word = result["synthesis"]["new"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["lemma"] == "秩序")
        .unwrap();
    assert_eq!(word["occurrences"], 3);
    assert_eq!(word["lineIndexes"], serde_json::json!([7, 12]));

    let mut spanish = body("es");
    spanish["lines"] = serde_json::json!([{"index": 4, "text": "La casa."}]);
    let (status, base) = request(a.clone(), path, spanish.clone()).await;
    assert_eq!(status, 200);
    spanish["lang"] = "es-MX".into();
    assert_eq!(request(a.clone(), path, spanish).await, (200, base));
    assert_eq!(request(a, path, body("xx-YY")).await.0, 400);
}

#[tokio::test]
async fn initial_annotation_and_overlay_use_the_same_status_rules() {
    let router = app();
    let (status, _) = request(
        router.clone(),
        "/v2/words/mark-known",
        serde_json::json!({"lang":"ja","lemma":"食べる"}),
    )
    .await;
    assert_eq!(status, 200);
    let (_, a) = request(
        router.clone(),
        "/v2/study/episode",
        serde_json::json!({"episodeId":"ep",
        "lang":"ja",
    "lines":[{"index":0,"text":"食べました。"}]}),
    )
    .await;
    let tokens = a["annotated"]["lines"][0]["tokens"].as_array().unwrap();
    assert!(tokens.iter().any(|t| t["status"] == "known"));
    assert!(tokens.iter().any(|t| t["reportable"] == false
        && t["status"].is_null()
        && t["bucket"].is_null()));
    let terms: Vec<_> = tokens
        .iter()
        .filter(|t| t["lemma"].is_string())
        .map(|t| {
            serde_json::json!({
                "lemma": t["lemma"],
                "surface": t["text"],
                "reportable": t["reportable"],
            })
        })
        .collect();
    let (_, coverage) = request(
        router,
        "/v2/study/coverage",
        serde_json::json!({"lang":"ja","terms":terms}),
    )
    .await;
    assert_eq!(coverage["labels"].as_array().unwrap().len(), terms.len());
    for (token, label) in tokens
        .iter()
        .filter(|t| t["lemma"].is_string())
        .zip(coverage["labels"].as_array().unwrap())
    {
        assert_eq!(token["status"], label["status"]);
        assert_eq!(token["bucket"], label["bucket"]);
    }
}
