use super::fixtures::{app, app_with_ai, item, req};
use super::*;

#[tokio::test]
async fn revealed_words_use_authenticated_tokenization_and_dictionary() {
    use serde_json::{json, Value};
    let app = app();
    let user = "Bearer dev:reader";
    let text = "窓を\n 開けてもいいですか。";
    let sentence = json!({"lang":"ja-JP","text":text});
    let word = "/v2/dict/ja-JP/%E7%AA%93";
    for (route, method) in [("/v2/tokenize", "POST"), (word, "GET")] {
        assert_eq!(
            req(&app, "", method, route, sentence.clone()).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    let (status, result) =
        req(&app, user, "POST", "/v2/tokenize", sentence).await;
    assert_eq!(status, StatusCode::OK);
    for field in ["tokens", "rawTokens"] {
        let tokens = result[field].as_array().unwrap();
        assert_eq!(
            tokens
                .iter()
                .map(|t| t["text"].as_str().unwrap())
                .collect::<String>(),
            text
        );
        assert!(tokens.iter().any(|t| t["lemma"] == "窓"));
    }
    let (status, result) = req(&app, user, "GET", word, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert!(result["entries"].to_string().contains("window"));
    assert_eq!(result["kanji"][0]["kanji"], "窓");
    assert!(result["kanji"][0].get("story").is_none());
    let (_, spanish) =
        req(&app, user, "GET", "/v2/dict/es/gato", Value::Null).await;
    assert_eq!(spanish["entries"], json!([]));
    assert_eq!(
        req(
            &app,
            user,
            "POST",
            "/v2/tokenize",
            json!({"lang":"ja","text":"x".repeat(16_001)})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn interest_is_private_deduplicated_and_does_not_reset_a_review() {
    let a = app();
    let path = "/v2/watch-review";
    assert_eq!(
        req(&a, "", "POST", path, item()).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (_, first) = req(&a, "Bearer dev:a", "POST", path, item()).await;
    let id = first["id"].as_str().expect("item id");
    let rated = format!("{path}/{id}");
    assert_eq!(
        req(
            &a,
            "Bearer dev:b",
            "PUT",
            &rated,
            serde_json::json!({"rating":"good"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let (_, rated_item) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &rated,
        serde_json::json!({"rating":"good"}),
    )
    .await;
    let (_, again) = req(&a, "Bearer dev:a", "POST", path, item()).await;
    assert_eq!(again["dueAtMs"], rated_item["dueAtMs"]);
    assert_eq!(
        req(&a, "Bearer dev:a", "GET", path, serde_json::Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(
        req(&a, "Bearer dev:b", "GET", path, serde_json::Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn explicit_bookmark_is_distinct_from_a_saved_hover_on_the_same_line() {
    let completion = concat!(
        r#"{"decision":"save","category":"new_expression","#,
        r#""focus":"～に手間取る","quote":"準備に手間取った","#,
        r#""meaning":"Took longer than expected getting ready","#,
        r#""reason":"Useful for explaining delays","#,
        r#""novelty":"A reusable expression for a task that takes longer "#,
        r#"than expected","confidence":0.95,"targetLemmas":[]}"#,
    );
    let fake = savi_cloud::ai::FakeLlm::default()
        .with_chat("watch-review-openrouter", Ok(completion));
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new(
            "openrouter",
            false,
            "openrouter/free",
        )],
        vec![],
        Arc::new(fake),
    )));
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["focus"] = "".into();
    hover["dwellMs"] = 1500.into();
    let (status, saved_hover) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
    assert_eq!(status, StatusCode::OK);

    let mut bookmark = item();
    bookmark["kind"] = "bookmark".into();
    bookmark["focus"] = "".into();
    let (status, saved_bookmark) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", bookmark).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(saved_hover["id"], saved_bookmark["id"]);
    assert_eq!(saved_bookmark["state"], "bookmark");
    let (_, list) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review",
        serde_json::Value::Null,
    )
    .await;
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
}
