use super::fixtures::{app, item, req};
use super::*;

#[tokio::test]
async fn no_strong_ai_leaves_candidate_pending_not_in_review() {
    let a = app();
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
    b["focus"] = "".into();
    b["dwellMs"] = 1500.into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    let (_, response) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review",
        serde_json::Value::Null,
    )
    .await;
    assert!(response["items"].as_array().unwrap().is_empty());
    assert_eq!(response["aiDecisions"][0]["status"], "pending");
}

#[tokio::test]
async fn candidates_are_not_due_and_actions_are_idempotent() {
    let a = app();
    let mut input = item();
    input["kind"] = "bookmark".into();
    let (status, first) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", input).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["state"], "bookmark");
    let path = format!("/v2/watch-review/{}", first["id"].as_str().unwrap());
    let (_, candidate) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"candidate",
            "actionId":uuid::Uuid::new_v4()}),
    )
    .await;
    assert_eq!(candidate["state"], "candidate");
    let (_, admitted) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"admit","actionId":uuid::Uuid::new_v4()}),
    )
    .await;
    assert_eq!(admitted["state"], "scheduled");
    let grade =
        serde_json::json!({"rating":"good","actionId":uuid::Uuid::new_v4()});
    let (_, once) = req(&a, "Bearer dev:a", "PUT", &path, grade.clone()).await;
    let (_, twice) = req(&a, "Bearer dev:a", "PUT", &path, grade).await;
    assert_eq!(once["schedule"]["reviews"], 1);
    assert_eq!(once, twice);
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"dismiss"}),
    )
    .await;
    let (_, restored) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"restore"}),
    )
    .await;
    assert_eq!(restored["dueAtMs"], once["dueAtMs"]);
}

#[tokio::test]
async fn admission_budget_is_shared_and_cannot_be_bypassed_by_retry() {
    let a = app();
    for i in 0..4 {
        let mut input = item();
        input["kind"] = "bookmark".into();
        input["focus"] = format!("target-{i}").into();
        input["lineStartMs"] = (i * 1000).into();
        input["lineEndMs"] = (i * 1000 + 500).into();
        let (_, row) =
            req(&a, "Bearer dev:a", "POST", "/v2/watch-review", input).await;
        let path = format!("/v2/watch-review/{}", row["id"].as_str().unwrap());
        let (status, _) = req(
            &a,
            "Bearer dev:a",
            "PUT",
            &path,
            serde_json::json!({"rating":"admit"}),
        )
        .await;
        assert_eq!(
            status,
            if i < 3 {
                StatusCode::OK
            } else {
                StatusCode::CONFLICT
            }
        );
    }
}

#[tokio::test]
async fn listening_feedback_creates_an_independent_candidate() {
    let a = app();
    let (_, original) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    let path = format!("/v2/watch-review/{}", original["id"].as_str().unwrap());
    let (_, graded) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"good"}),
    )
    .await;
    let (_, listening) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"listening"}),
    )
    .await;
    assert_ne!(listening["id"], original["id"]);
    assert_eq!(listening["state"], "candidate");
    assert!(listening["schedule"].is_null());
    let (_, all) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review",
        serde_json::Value::Null,
    )
    .await;
    let saved = all["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == original["id"])
        .unwrap();
    assert_eq!(saved["schedule"], graded["schedule"]);
}

#[tokio::test]
async fn feedback_removes_due_obligation_without_erasing_grade_history() {
    let a = app();
    let (_, row) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    let path = format!("/v2/watch-review/{}", row["id"].as_str().unwrap());
    let (_, graded) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"good"}),
    )
    .await;
    let (status, feedback) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"too_hard"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(feedback["state"], "candidate");
    assert_eq!(feedback["feedback"], "too_hard");
    assert_eq!(feedback["schedule"], graded["schedule"]);
}

#[tokio::test]
async fn explicit_episode_grade_admits_and_rates_once_without_a_separate_admit()
{
    let a = app();
    let mut input = item();
    input["kind"] = "bookmark".into();
    let (_, row) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", input).await;
    let path = format!("/v2/watch-review/{}", row["id"].as_str().unwrap());
    assert_eq!(row["state"], "bookmark");
    let action = serde_json::json!({"rating":"episode_good",
         "actionId":uuid::Uuid::new_v4()});
    let (status, rated) =
        req(&a, "Bearer dev:a", "PUT", &path, action.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rated["state"], "scheduled");
    assert_eq!(rated["schedule"]["reviews"], 1);
    let (_, retry) = req(&a, "Bearer dev:a", "PUT", &path, action).await;
    assert_eq!(retry["schedule"], rated["schedule"]);
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"dismiss"}),
    )
    .await;
    let (status, _) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &path,
        serde_json::json!({"rating":"episode_good"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn known_feedback_updates_exact_focus_knowledge_and_retry_is_safe() {
    let a = app();
    let (_, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    let id = saved["id"].as_str().unwrap();
    let body = serde_json::json!({"rating":"already_known",
        "actionId":uuid::Uuid::new_v4()});
    for _ in 0..2 {
        assert_eq!(
            req(
                &a,
                "Bearer dev:a",
                "PUT",
                &format!("/v2/watch-review/{id}"),
                body.clone()
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    let (_, report) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/words/ja/buckets",
        serde_json::Value::Null,
    )
    .await;
    assert_eq!(report["buckets"]["手間取る"], "known", "{report}");
    assert!(
        !report.to_string().contains("準備"),
        "Sentence constituents must not become known: {report}"
    );
    let (_, other) = req(
        &a,
        "Bearer dev:b",
        "GET",
        "/v2/words/ja/buckets",
        serde_json::Value::Null,
    )
    .await;
    assert!(!other.to_string().contains("手間取る"));
}
