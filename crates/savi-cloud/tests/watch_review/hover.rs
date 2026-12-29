use super::fixtures::{app, app_with_ai, item, req};
use super::untimed_hover::hover_app;
use super::*;

#[tokio::test]
async fn rejects_invalid_cues_and_short_hover() {
    let a = app();
    let mut b = item();
    b["kind"] = "hover".into();
    b["dwellMs"] = 100.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    b["dwellMs"] = 1600.into();
    b["lineEndMs"] = 1.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn hover_requires_opt_in_and_preserves_dismissal() {
    let a = hover_app(Arc::new(InMemoryStore::default()));
    let mut b = item();
    b["kind"] = "hover".into();
    b["focus"] = "".into();
    b["dwellMs"] = 1500.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone())
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            "/v2/settings/saviSavePausedHovers",
            serde_json::json!({"value":true,"updatedAtMs":1})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let path = format!("/v2/watch-review/{}", saved["id"].as_str().unwrap());
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &path,
            serde_json::json!({"rating":"dismiss"})
        )
        .await
        .1["dismissed"],
        true
    );
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .1["dismissed"],
        true
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &path,
            serde_json::json!({"rating":"restore"})
        )
        .await
        .1["dismissed"],
        false
    );
}

#[tokio::test]
async fn known_ordinary_hover_is_skipped_cached_and_private() {
    let completion = concat!(
        r#"{"decision":"skip","category":"already_known","focus":"","quote":"#,
        r#""","meaning":"","reason":"This is the same straightforward use "#,
        r#"already covered by the mature "#,
        r#"card","novelty":"","confidence":0.95,"targetLemmas":[]}"#,
    );
    let fake = Arc::new(
        savi_cloud::ai::FakeLlm::default()
            .with_chat("watch-review-openrouter", Ok(completion)),
    );
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new(
            "openrouter",
            false,
            "openrouter/free",
        )],
        vec![],
        fake.clone(),
    )));
    let snap = serde_json::json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"準備",
        "method":"highlighted target",
        "intervalDays":60,
        "suspended":false,
        "reviewed":true}]});
    assert_eq!(
        req(&a, "", "PUT", "/v2/watch-review/knowledge", snap.clone())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            "/v2/watch-review/knowledge",
            snap
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, knowledge) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review/knowledge?lang=ja",
        serde_json::Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(knowledge["available"], true);
    assert_eq!(knowledge["entries"], 1);
    assert!(knowledge["observedAtMs"].as_i64().unwrap() > 0);
    assert_eq!(
        req(
            &a,
            "Bearer dev:b",
            "GET",
            "/v2/watch-review/knowledge?lang=ja",
            serde_json::Value::Null,
        )
        .await
        .1["available"],
        false,
    );
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut b = item();
    b["kind"] = "hover".into();
    b["lineText"] = "準備。".into();
    b["focus"] = "".into();
    b["dwellMs"] = 1500.into();
    let (status, first) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["decision"], "skipped");
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .1["decision"],
        "skipped"
    );
    assert_eq!(fake.chat_calls().len(), 1);
    let (_, mine) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review",
        serde_json::Value::Null,
    )
    .await;
    assert!(mine["items"].as_array().unwrap().is_empty());
    assert_eq!(mine["aiDecisions"][0]["status"], "skipped");
    let (_, other) = req(
        &a,
        "Bearer dev:b",
        "GET",
        "/v2/watch-review",
        serde_json::Value::Null,
    )
    .await;
    assert!(other["aiDecisions"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn japanese_background_mode_does_not_capture_spanish_hovers() {
    use serde_json::json;
    let completion = concat!(
        r#"{"decision":"save","category":"new_expression","focus":"preparar "#,
        r#"la comida","quote":"Preparé la comida","meaning":"prepared the "#,
        r#"food","reason":"Useful expression","novelty":"A reusable "#,
        r#"collocation for meal "#,
        r#"preparation","confidence":0.95,"targetLemmas":[]}"#,
    );
    let fake = Arc::new(
        savi_cloud::ai::FakeLlm::default()
            .with_chat("watch-review-openrouter", Ok(completion)),
    );
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new(
            "openrouter",
            false,
            "openrouter/free",
        )],
        vec![],
        fake.clone(),
    )));
    for key in ["saviSavePausedHovers", "saviBackgroundReview"] {
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &format!("/v2/settings/{key}"),
            json!({"value":true,"updatedAtMs":1}),
        )
        .await;
    }
    let mut hover = item();
    hover["lang"] = "es".into();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1800.into();
    hover["lineText"] = "Preparé la comida".into();
    let (status, body) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review",
        hover.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/watch-review/baseline",
        json!({"records":[{"id":"seed",
        "forms":["食べる"],
        "meaning":"eat",
        "source":"confirmed",
    "points":[]}]}),
    )
    .await;
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviBackgroundReview",
        json!({"value":false,"updatedAtMs":2}),
    )
    .await;
    let (status, body) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(
        !fake.chat_calls().is_empty(),
        "Spanish keeps its existing selector"
    );
}

#[tokio::test]
async fn hover_reuses_existing_learning_evidence_without_another_ai_call() {
    let a = app();
    let (_, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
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
    hover["dwellMs"] = 1600.into();
    hover["focus"] = "".into();
    let (status, again) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["id"], saved["id"]);
}
