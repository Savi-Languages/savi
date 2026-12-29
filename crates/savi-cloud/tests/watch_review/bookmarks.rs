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

#[tokio::test]
async fn bookmark_changes_leave_review_and_knowledge_independent() {
    let a = app();
    let path = "/v2/watch-review";
    let saved = "/v2/watch-review?saved=true";
    let user = "Bearer dev:bookmarks";
    let mut body = item();
    body["bookmarked"] = false.into();
    let (_, first) = req(&a, user, "POST", path, body).await;
    let id = first["id"].as_str().unwrap();
    let edit = format!("{path}/{id}");
    for (action, count) in [
        ("save_bookmark", 1),
        ("save_bookmark", 1),
        ("remove_bookmark", 0),
        ("remove_bookmark", 0),
    ] {
        let mutation = serde_json::json!({"rating":action});
        let (status, current) = req(&a, user, "PUT", &edit, mutation).await;
        assert_eq!(status, StatusCode::OK);
        for field in ["schedule", "dueAtMs", "state", "feedback", "dismissed"] {
            assert_eq!(current[field], first[field]);
        }
        let (_, list) =
            req(&a, user, "GET", saved, serde_json::Value::Null).await;
        assert_eq!(list["items"].as_array().unwrap().len(), count);
        let (_, other) = req(
            &a,
            "Bearer dev:other",
            "GET",
            saved,
            serde_json::Value::Null,
        )
        .await;
        assert!(other["items"].as_array().unwrap().is_empty());
    }
    let (_, review) = req(&a, user, "GET", path, serde_json::Value::Null).await;
    assert_eq!(review["items"][0]["id"], first["id"]);
    assert_eq!(review["items"][0]["bookmarked"], false);
}

#[tokio::test]
async fn bookmark_study_reuses_an_existing_exact_target() {
    let a = app();
    let user = "Bearer dev:video";
    let path = "/v2/watch-review";
    let (_, target) = req(&a, user, "POST", path, item()).await;
    let mut source = item();
    source["kind"] = "bookmark".into();
    source["bookmarked"] = false.into();
    let (status, study) = req(&a, user, "POST", path, source.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(study["id"], target["id"]);
    assert_eq!(study["state"], "scheduled");
    source["bookmarked"] = true.into();
    let (_, saved) = req(&a, user, "POST", path, source).await;
    assert_ne!(saved["id"], target["id"]);
    assert_eq!(saved["state"], "bookmark");
}

#[tokio::test]
async fn episode_grade_hard_and_easy_are_idempotent() {
    for rating in ["episode_hard", "episode_easy"] {
        let a = app();
        let user = "Bearer dev:four";
        let mut input = item();
        input["kind"] = "bookmark".into();
        let (_, row) = req(&a, user, "POST", "/v2/watch-review", input).await;
        let path = format!("/v2/watch-review/{}", row["id"].as_str().unwrap());
        let action = serde_json::json!({"rating":rating,
            "actionId":uuid::Uuid::new_v4()});
        for _ in 0..2 {
            let (status, graded) =
                req(&a, user, "PUT", &path, action.clone()).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(graded["state"], "scheduled");
            assert_eq!(graded["schedule"]["reviews"], 1);
        }
    }
}
