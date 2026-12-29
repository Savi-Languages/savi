use super::fixtures::{app_with_ai, item, req, BaselineTutor};
use super::*;

#[tokio::test]
async fn complete_history_is_account_scoped_and_rechecks_cached_pending() {
    let tutor = Arc::new(BaselineTutor::default());
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new("anthropic", true, "test")],
        vec![],
        tutor.clone(),
    )));
    for user in ["Bearer dev:a", "Bearer dev:b"] {
        req(
            &a,
            user,
            "PUT",
            "/v2/settings/saviSavePausedHovers",
            serde_json::json!({"value":true,"updatedAtMs":1}),
        )
        .await;
        req(
            &a,
            user,
            "PUT",
            "/v2/watch-review/knowledge",
            serde_json::json!({"lang":"ja",
            "observedAtMs":savi_core::event::now_ms(),
            "entries":[{"text":"準備",
            "method":"highlighted target",
            "intervalDays":60,
            "suspended":false,
            "reviewed":true}]}),
        )
        .await;
    }
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1500.into();
    hover["focus"] = "".into();
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review",
            hover.clone()
        )
        .await
        .0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    // Same evidence is cached before the preference changes.
    req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review",
        hover.clone(),
    )
    .await;
    assert_eq!(tutor.0.lock().unwrap().len(), 1);
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            "/v2/settings/saviRecordedHistoryComplete",
            serde_json::json!({"value":true,"updatedAtMs":2})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, saved) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review",
        hover.clone(),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "changed baseline must bypass old pending assessment"
    );
    assert_eq!(saved["state"], "candidate");
    assert_eq!(
        req(&a, "Bearer dev:b", "POST", "/v2/watch-review", hover)
            .await
            .0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    let calls = tutor.0.lock().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[1]["knowledgeBaseline"], "recorded_history_complete");
    assert_eq!(calls[2]["knowledgeBaseline"], "open_world");
    let words = calls[1]["wordEvidence"].as_array().unwrap();
    assert_eq!(
        words.iter().find(|w| w["lemma"] == "準備").unwrap()["status"],
        "known"
    );
    assert_eq!(
        words.iter().find(|w| w["lemma"] == "手間取る").unwrap()["status"],
        "new_to_baseline"
    );
}

#[tokio::test]
async fn reviewed_learning_point_is_included_in_future_ai_evidence() {
    let tutor = Arc::new(BaselineTutor::default());
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new("anthropic", true, "test")],
        vec![],
        tutor.clone(),
    )));
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut learned = item();
    learned["focus"] = "手間取る".into();
    learned["lineText"] = "準備に手間取った".into();
    let (_, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", learned).await;
    let id = saved["id"].as_str().unwrap();
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        &format!("/v2/watch-review/{id}"),
        serde_json::json!({"rating":"good","actionId":uuid::Uuid::new_v4()}),
    )
    .await;

    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1500.into();
    hover["focus"] = "".into();
    hover["lineStartMs"] = 5000.into();
    hover["lineEndMs"] = 7000.into();
    hover["lineText"] = "また準備に手間取った".into();
    req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;

    let calls = tutor.0.lock().unwrap();
    let prior = calls[0]["existingReviewTargets"].as_array().unwrap();
    assert_eq!(prior.len(), 1);
    assert_eq!(prior[0]["focus"], "手間取る");
    assert_eq!(prior[0]["state"], "scheduled");
    assert_eq!(prior[0]["scheduleReviews"], 1);
    assert!(prior[0]["stabilityDays"].as_f64().unwrap() > 0.0);
}
