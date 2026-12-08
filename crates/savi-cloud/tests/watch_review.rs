use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use savi_core::analyzer::AnalyzerRegistry;
use std::sync::Arc;
use tower::ServiceExt;
fn app() -> axum::Router {
    app_with_ai(None)
}
fn app_with_ai(ai: Option<Arc<savi_cloud::ai::AiState>>) -> axum::Router {
    app_with_store(Arc::new(InMemoryStore::default()), ai)
}
fn app_with_store(
    store: Arc<dyn savi_cloud::store::Store>,
    ai: Option<Arc<savi_cloud::ai::AiState>>,
) -> axum::Router {
    build_router(Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }))
}
async fn req(
    a: &axum::Router,
    user: &str,
    method: &str,
    path: &str,
    b: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let r = a
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("authorization", user)
                .header("content-type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}
fn item() -> serde_json::Value {
    serde_json::json!({"lang":"ja",
        "episodeId":"netflix:1",
        "show":"Show",
        "episodeTitle":"Episode 1",
        "lineStartMs":2000,
        "lineEndMs":4000,
        "lineText":"準備に手間取った",
        "focus":"手間取る",
        "meaning":"Took longer than expected",
        "reason":"Useful expression",
        "kind":"learn"})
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
    let completion = concat!(
        r#"{"decision":"save","category":"new_expression","focus":"～に手間取る",""#,
        r#"quote":"準備に手間取った","meaning":"Took longer than expected getting "#,
        r#"ready","reason":"Useful for explaining delays","novelty":"A "#,
        r#"reusable expression for a task that takes longer than "#,
        r#"expected","confidence":0.95,"targetLemmas":[]}"#,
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

#[cfg(feature = "postgres")]
#[tokio::test]
async fn local_postgres_preserves_review_state_across_connections() {
    use savi_cloud::store::{PgStore, Store};
    let Ok(url) = std::env::var("SAVI_TEST_DATABASE_URL") else {
        return;
    };
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.host_str(), Some("127.0.0.1"));
    assert_eq!(parsed.path(), "/savi_feature_test");
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    let user = format!("watch-review-test-{}", uuid::Uuid::new_v4());
    let value = savi_cloud::watch_review::WatchItem {
        text_timing: "timed".into(),
        id: "test-line".into(),
        lang: "ja".into(),
        episode_id: "test:1".into(),
        show: "Test".into(),
        episode_title: "Test".into(),
        line_start_ms: 1000,
        line_end_ms: 2000,
        line_text: "テスト".into(),
        focus: "テスト".into(),
        meaning: "test".into(),
        reason: "test fixture".into(),
        kind: "learn".into(),
        created_at_ms: 1,
        due_at_ms: 1,
        dismissed: false,
        state: "scheduled".into(),
        context: vec![],
        learning_kind: "vocabulary".into(),
        schedule: None,
        admitted_at_ms: None,
        feedback: None,
    };
    store.watch_review_save(&user, value.clone()).await.unwrap();
    store
        .watch_review_action(
            &user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: value.id.clone(),
                action: "dismiss".into(),
                at_ms: 10000,
            },
            3,
        )
        .await
        .unwrap()
        .unwrap();
    let duplicate =
        store.watch_review_save(&user, value.clone()).await.unwrap();
    assert!(duplicate.dismissed);
    assert_eq!(duplicate.due_at_ms, 1);
    assert!(store
        .watch_review_action(
            "other-user",
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: value.id.clone(),
                action: "restore".into(),
                at_ms: 10000
            },
            3
        )
        .await
        .unwrap()
        .is_none());
    store
        .watch_context_put(&user, "decision:test", r#"{"status":"pending"}"#)
        .await
        .unwrap();
    assert_eq!(store.watch_context_recent(&user).await.unwrap().len(), 1);
    assert!(store
        .watch_context_recent("other-user")
        .await
        .unwrap()
        .is_empty());
    drop(store);
    let fresh = PgStore::connect_for_tests(&url).await.unwrap();
    assert_eq!(
        fresh
            .watch_context_get(&user, "decision:test")
            .await
            .unwrap()
            .as_deref(),
        Some(r#"{"status":"pending"}"#)
    );
    let rows = fresh.watch_review_list(&user).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].dismissed);
    assert_eq!(rows[0].due_at_ms, 1);
}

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
async fn an_alternate_context_does_not_create_a_duplicate_learning_point() {
    let a = app();
    req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    let mut alternate = item();
    alternate["kind"] = "bookmark".into();
    alternate["lineStartMs"] = 5000.into();
    alternate["lineEndMs"] = 7000.into();
    let (_, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", alternate).await;
    let path = format!("/v2/watch-review/{}", saved["id"].as_str().unwrap());
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &path,
            serde_json::json!({"rating":"admit"})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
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

/// Capture the real model input and return a bounded decision from that input.
#[derive(Default)]
struct BaselineTutor(std::sync::Mutex<Vec<serde_json::Value>>);
impl savi_cloud::ai::LlmTransport for BaselineTutor {
    fn chat(
        &self,
        _: &savi_cloud::ai::ChatProvider,
        messages: &[savi_cloud::ai::ChatMessage],
        _: u32,
    ) -> Result<savi_cloud::ai::Completion, savi_cloud::ai::LlmError> {
        let context: serde_json::Value =
            serde_json::from_str(&messages.last().unwrap().content).unwrap();
        let complete =
            context["knowledgeBaseline"] == "recorded_history_complete";
        self.0.lock().unwrap().push(context);
        let answer = if complete {
            serde_json::json!({
                "decision": "save",
                "category": "new_word",
                "focus": "手間取る",
                "quote": "手間取った",
                "meaning": "to take time or have trouble doing something",
                "reason": concat!(
                    "This useful verb has no prior matching study or ",
                    "encounter history in the chosen baseline"
                ),
                "novelty": "",
                "confidence": 0.95,
                "targetLemmas": ["手間取る"],
            })
        } else {
            serde_json::json!({"decision":"defer",
                "category":"uncertain",
                "focus":"",
                "quote":"",
                "meaning":"",
                "reason":"The learner's baseline is not declared complete",
                "novelty":"",
                "confidence":0.6,
                "targetLemmas":[]})
        };
        Ok(savi_cloud::ai::Completion {
            text: answer.to_string(),
            truncated: false,
            usage: None,
        })
    }
    fn translate(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: std::time::Duration,
    ) -> Result<savi_cloud::ai::DeeplResult, savi_cloud::ai::LlmError> {
        unreachable!()
    }
}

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

#[tokio::test]
async fn anki_examples_prefer_exact_targets_and_drop_trivial_duplicate_matches()
{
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
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/watch-review/knowledge",
        serde_json::json!({
            "lang":"ja",
            "observedAtMs":savi_core::event::now_ms(),
            "entries":[
                {"text":"手",
                    "method":"highlighted target",
                    "intervalDays":100,
                    "suspended":false,
                    "reviewed":true},
                {"text":"手間",
                    "method":"highlighted target",
                    "intervalDays":100,
                    "suspended":false,
                    "reviewed":true},
                {"text":"気",
                    "method":"highlighted target",
                    "intervalDays":100,
                    "suspended":false,
                    "reviewed":true},
                {"text":"準備に手間取った",
                    "method":"whole card prompt",
                    "intervalDays":10,
                    "suspended":false,
                    "reviewed":true},
                {"text":"手間取る",
                    "method":"highlighted target",
                    "intervalDays":1,
                    "suspended":true,
                    "reviewed":false},
                {"text":"手間取る",
                    "method":"highlighted target",
                    "intervalDays":60,
                    "suspended":false,
                    "reviewed":true},
                {"text":"仕事に手間取る",
                    "method":"whole card prompt",
                    "intervalDays":30,
                    "suspended":false,
                    "reviewed":true}
            ]
        }),
    )
    .await;
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1500.into();
    hover["focus"] = "".into();
    hover["lineText"] = "準備に手間取った".into();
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

    hover["lineStartMs"] = 5000.into();
    hover["lineEndMs"] = 7000.into();
    hover["lineText"] = "気がする".into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover)
            .await
            .0,
        StatusCode::SERVICE_UNAVAILABLE
    );

    let calls = tutor.0.lock().unwrap();
    let examples = calls[0]["relatedAnkiStudyExamples"].as_array().unwrap();
    let texts: Vec<_> = examples
        .iter()
        .map(|entry| entry["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        texts,
        vec!["手間取る", "準備に手間取った", "仕事に手間取る"]
    );
    assert_eq!(examples[0]["intervalDays"], 60);
    assert_eq!(examples[0]["reviewed"], true);
    let single_character_examples =
        calls[1]["relatedAnkiStudyExamples"].as_array().unwrap();
    assert_eq!(single_character_examples[0]["text"], "気");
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
#[tokio::test]
async fn adds_many_targets_from_one_line_without_resetting_reviews() {
    let a = app();
    let mut b = item();
    b["lineText"] = "検察官は ありもしない制約を 義務付けられる".into();
    b["focus"] = "ありもしない".into();
    let (_, parent) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b).await;
    let path = format!(
        "/v2/watch-review/{}/targets",
        parent["id"].as_str().unwrap()
    );
    let selected = serde_json::json!({"targets":[{"quote":"検察官","focus":"検察官"},
        {"quote":"義務付けられる","focus":"義務付ける"}]});
    assert_eq!(
        req(&a, "Bearer dev:b", "POST", &path, selected.clone())
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (status, saved) =
        req(&a, "Bearer dev:a", "POST", &path, selected.clone()).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let targets = saved["items"].as_array().unwrap();
    assert_eq!(targets.len(), 2);
    assert_eq!(targets[1]["lineText"], parent["lineText"]);
    let id = targets[0]["id"].as_str().unwrap();
    let (_, rated) = req(
        &a,
        "Bearer dev:a",
        "PUT",
        &format!("/v2/watch-review/{id}"),
        serde_json::json!({"rating":"good"}),
    )
    .await;
    let (_, again) = req(&a, "Bearer dev:a", "POST", &path, selected).await;
    assert_eq!(again["items"][0]["dueAtMs"], rated["dueAtMs"]);
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            &path,
            serde_json::json!({"targets":[{"quote":"不存在","focus":"不存在"}]})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}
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

#[test]
fn discovery_and_hover_admission_budgets_are_separate() {
    use savi_cloud::watch_review::{check_admission, WatchAction, WatchItem};
    let make = |id: usize, kind: &str| -> WatchItem {
        serde_json::from_value(serde_json::json!({
            "id":id.to_string(),
                "lang":"ja",
                "episodeId":"ep",
                "show":"show",
                "episodeTitle":"ep",
                "lineStartMs":0,
                "lineEndMs":1000,
            "lineText":"test",
                "focus":format!("word{id}"),
                "meaning":"test",
                "reason":"test",
                "kind":kind,
                "createdAtMs":0,
                "dueAtMs":0,
                "dismissed":false,
            "state":"candidate"
        }))
        .unwrap()
    };
    let mut items: Vec<_> = (0..20).map(|i| make(i, "hover")).collect();
    items.extend((20..31).map(|i| make(i, "discovery")));
    items.push(make(31, "hover"));
    let mut actions = vec![];
    for i in 0..30 {
        let a = WatchAction {
            id: uuid::Uuid::new_v4(),
            item_id: i.to_string(),
            action: "admit".into(),
            at_ms: 1000,
        };
        assert!(
            check_admission(&items, &actions, &a, 20).is_ok(),
            "admit {i}"
        );
        savi_cloud::watch_review::apply_action(&mut items[i], &a).unwrap();
        actions.push(a);
    }
    for (id, rating) in [(30, "admit"), (30, "episode_good"), (31, "admit")] {
        let a = WatchAction {
            id: uuid::Uuid::new_v4(),
            item_id: id.to_string(),
            action: rating.into(),
            at_ms: 1000,
        };
        assert!(
            check_admission(&items, &actions, &a, 20).is_err(),
            "cannot bypass exhausted {id}"
        );
    }
    // Moving one of today’s ten discoveries back to bookmarks does not
    // make it an eleventh learning point when studied again.
    items[20].state = "bookmark".into();
    let same = WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: "20".into(),
        action: "episode_good".into(),
        at_ms: 2000,
    };
    assert!(check_admission(&items, &actions, &same, 20).is_ok());
    // A repeat grade sharing its admission millisecond is not another
    // new discovery. The tenth distinct item can still be admitted.
    items[29].admitted_at_ms = None;
    actions.push(WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: "21".into(),
        action: "episode_good".into(),
        at_ms: 1000,
    });
    let tenth = WatchAction {
        item_id: "30".into(),
        ..same
    };
    assert!(check_admission(&items, &actions, &tenth, 20).is_ok());
    let tomorrow = WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: "30".into(),
        action: "admit".into(),
        at_ms: 86401000,
    };
    // Existing due reviews must not consume today's new discovery allowance.
    assert!(check_admission(&items, &actions, &tomorrow, 20).is_ok());
}

#[tokio::test]
async fn discoveries_require_opt_in_and_validate_sources_before_saving() {
    use serde_json::json;
    let pick = |index: usize, focus: &str, lemma: &str| {
        json!({
            "lineIndex":index,
            "decision":"save",
            "category":"new_word",
            "focus":focus,
            "quote":if index==0 {"準備が必要です。"}else{"約束を守る。"},
            "meaning":"Useful contextual meaning",
            "reason":"Useful in everyday planning",
            "novelty":"",
            "confidence":0.95,
            "targetLemmas":[lemma]
        })
    };
    let completion = json!({"picks":[pick(0,"準備","準備"),
        pick(0,"必要","必要"),
        pick(1,"約束","約束"),
        pick(0,"猫","準備")],
        "summary":"One useful gap."})
    .to_string();
    let fake = Arc::new(
        savi_cloud::ai::FakeLlm::default()
            .with_chat("episode-discovery-openrouter", Ok(&completion)),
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
    const SUBS: &str = concat!(
        "1\n00:00:01,000 --> 00:00:02,000\n準備が必要です。本を読む。\n\n",
        "2\n00:00:03,000 --> 00:00:04,000\n約束を守る。本を読んだ。\n"
    );
    let body = json!({
        "lang": "ja",
        "episodeId": "test-discovery",
        "subtitles": SUBS,
        "watchedStartsMs": [1000],
    });
    assert_eq!(
        req(&a, "", "POST", "/v2/watch-review/discover", body.clone())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review/discover",
            body.clone()
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert!(fake.chat_calls().is_empty());
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviEpisodeDiscoveries",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/watch-review/knowledge",
        json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"必要",
        "method":"word",
        "intervalDays":60,
        "reviewed":true,
        "suspended":false},
        {"text":" 読ん ","method":"word","intervalDays":40,
        "reviewed":true,"suspended":false},
        {"text":"読ん","method":"word","intervalDays":1,
        "reviewed":true,"suspended":false}]}),
    )
    .await;
    let (status, result) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review/discover",
        body.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["added"], 1, "{result}");
    assert_eq!(result["picks"][0]["focus"], "準備");
    assert_eq!(result["fullTranscriptLines"], 2);
    let inputs = fake.chat_inputs();
    let payload: serde_json::Value =
        serde_json::from_str(&inputs[0][1].content).unwrap();
    assert_eq!(
        payload["transcript"].as_array().unwrap().len(),
        2,
        "Full episode is context, including the unwatched cue"
    );
    assert!(payload["candidates"].as_array().unwrap().iter().all(|c| c
        ["lineIndices"]
        .as_array()
        .unwrap()
        .iter()
        .all(|i| i == 0)));
    assert!(!payload["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["lemma"] == "必要"));
    assert!(payload["wordEvidence"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["lemma"] == "必要" && e["status"] == "known"));

    // The first eligible cue uses the base form. The studied inflection
    // occurs only in the subsequent, unwatched source context.
    assert!(payload["wordEvidence"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["lemma"] == "読む" && e["status"] == "known"));
    assert!(!payload["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["lemma"] == "読む"));

    // Repeat and another device share one cached result, with no second model
    // call.
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review/discover",
            body
        )
        .await
        .1,
        result
    );
    assert_eq!(fake.chat_calls().len(), 1);
    let (_, items) =
        req(&a, "Bearer dev:a", "GET", "/v2/watch-review", json!(null)).await;
    assert_eq!(items["items"].as_array().unwrap().len(), 1);
    assert_eq!(items["items"][0]["kind"], "discovery");
    assert_eq!(items["items"][0]["state"], "scheduled");
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "GET",
            "/v2/watch-review/discover",
            json!(null)
        )
        .await
        .1["used"],
        1
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:b",
            "GET",
            "/v2/watch-review/discover",
            json!(null)
        )
        .await
        .1["used"],
        0
    );
}

#[tokio::test]
async fn discoveries_exclude_saved_targets_and_allow_zero_results() {
    use serde_json::json;
    let a = app();
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviEpisodeDiscoveries",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    // An existing learning target excludes the same inflected lemma on another
    // cue.
    let mut saved = item();
    saved["focus"] = json!("準備");
    req(&a, "Bearer dev:a", "POST", "/v2/watch-review", saved).await;
    let body = json!({"lang":"ja",
        "episodeId":"test-zero",
        "subtitles":"1\n00:00:01,000 --> 00:00:02,000\n準備。\n",
        "watchedStartsMs":[1000]});
    let (status, r) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review/discover",
        body,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["added"], 0);
}

#[tokio::test]
async fn spotify_untimed_bookmarks_dedupe_by_text_and_keep_timing_absent() {
    let a = app();
    let mut b = item();
    b["episodeId"] = serde_json::json!("spotify:track:1234567890123456789012");
    b["kind"] = serde_json::json!("bookmark");
    b["textTiming"] = serde_json::json!("untimed");
    b["lineStartMs"] = serde_json::json!(0);
    b["lineEndMs"] = serde_json::json!(0);
    let (status, first) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["textTiming"], "untimed");
    assert_eq!(first["state"], "bookmark");
    let (_, retry) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(first["id"], retry["id"]);
    b["lineText"] = serde_json::json!("Another real line of supplied text");
    let (_, other) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_ne!(first["id"], other["id"]);
    b["lineEndMs"] = serde_json::json!(3000);
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn review_shelf_groups_sources_and_pages_only_ready_private_items() {
    check_shelf(app(), "test-shelf").await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_review_shelf_reads_and_refreshes_private_pages() {
    use savi_cloud::store::PgStore;
    let Ok(url) = std::env::var("SAVI_TEST_DATABASE_URL") else {
        return;
    };
    let store = Arc::new(PgStore::connect_for_tests(&url).await.unwrap());
    store.migrate().await.unwrap();
    let owner = format!("shelf-{}", uuid::Uuid::new_v4());
    let app = app_with_store(store, None);
    check_shelf(app.clone(), &owner).await;

    // Simulate pre-shelf clients. Each request may project at most 128
    // legacy rows, while a newer grade must be visible on the next page.
    let user = format!("Bearer dev:{owner}");
    let mut source = item();
    source["kind"] = "bookmark".into();
    source["episodeTitle"] = "Cold shelf".into();
    source["episodeId"] = "legacy-batch".into();
    source["focus"] = "".into();
    let (_, seed) = req(&app, &user, "POST", "/v2/watch-review", source).await;
    let seed_id = seed["id"].as_str().unwrap();
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    use sqlx::Connection;
    sqlx::query(
        "INSERT INTO watch_review(user_id,id,payload,due_at_ms)
         SELECT $1, 'old-' || i, ($2::jsonb ||
           jsonb_build_object('id','old-' || i))::text, $3
         FROM generate_series(1,129) i",
    )
    .bind(&owner)
    .bind(seed.to_string())
    .bind(seed["dueAtMs"].as_i64().unwrap())
    .execute(&mut db)
    .await
    .unwrap();
    let path = "/v2/watch-review/episodes?lang=ja&q=cold";
    let nil = serde_json::Value::Null;
    let (status, warming) = req(&app, &user, "GET", path, nil.clone()).await;
    assert_eq!(status, StatusCode::OK, "{warming}");
    assert_eq!(warming["preparing"], true);
    assert_eq!(warming["episodes"], serde_json::json!([]));
    let (_, ready) = req(&app, &user, "GET", path, nil.clone()).await;
    assert_eq!(ready["episodes"][0]["ready"], 130);
    let rate = format!("/v2/watch-review/{seed_id}");
    let (status, graded) = req(
        &app,
        &user,
        "PUT",
        &rate,
        serde_json::json!({"rating":"episode_good"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{graded}");
    let (_, after) = req(&app, &user, "GET", path, nil).await;
    assert_eq!(after["episodes"][0]["ready"], 129);
}

async fn check_shelf(app: axum::Router, owner: &str) {
    use serde_json::json;
    let shelf = "/v2/watch-review/episodes";
    let path = "/v2/watch-review";
    let user: &str = &format!("Bearer dev:{owner}");
    let null = serde_json::Value::Null;
    assert_eq!(
        req(&app, "", "GET", &format!("{shelf}?lang=ja"), null.clone())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    for index in 0..36 {
        let mut capture = item();
        capture["kind"] = json!("bookmark");
        capture["show"] = json!("Antihero");
        capture["focus"] = json!("");
        capture["episodeId"] = json!(format!("reading:book:{index}"));
        capture["episodeTitle"] = json!("Antihero S01E02");
        if index == 35 {
            capture["episodeId"] = json!("netflix:episode-2");
            capture["episodeTitle"] = json!("S01E02 Episode 2");
        }
        let (status, reply) = req(&app, user, "POST", path, capture).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }
    // A shared title alone does not identify a recording.
    for id in ["quiet-a", "quiet-b"] {
        let mut capture = item();
        capture["episodeId"] = json!(id);
        capture["episodeTitle"] = json!("Quiet evening");
        let (status, reply) = req(&app, user, "POST", path, capture).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }
    let get = |params: &[(&str, &str)]| {
        let qs = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(params.iter().copied())
            .finish();
        format!("{shelf}?lang=ja&{qs}")
    };
    let (_, other) =
        req(&app, "Bearer dev:b", "GET", &get(&[]), null.clone()).await;
    assert_eq!(other["episodes"], json!([]));
    let (_, wrong_language) =
        req(&app, user, "GET", &format!("{shelf}?lang=es"), null.clone()).await;
    assert_eq!(wrong_language["episodes"], json!([]));
    let (_, first) =
        req(&app, user, "GET", &get(&[("limit", "1")]), null.clone()).await;
    assert_eq!(first["episodes"].as_array().unwrap().len(), 1);
    let grouped = &first["episodes"][0];
    assert_eq!(grouped["title"], "Antihero S01E02");
    assert_eq!(grouped["ready"], 36);
    assert_eq!(grouped["saved"], 36);
    assert_eq!(first["items"], json!([]));
    assert!(grouped.get("lineText").is_none());
    let cursor = first["next"].as_str().unwrap();
    let (_, second) =
        req(&app, user, "GET", &get(&[("after", cursor)]), null.clone()).await;
    let rest = second["episodes"].as_array().unwrap();
    assert_eq!(rest.len(), 2);
    assert_ne!(rest[0]["key"], rest[1]["key"]);
    let key = grouped["key"].as_str().unwrap();
    let card_page =
        get(&[("episode", key), ("show", "Antihero"), ("limit", "900")]);
    let (_, batch) = req(&app, user, "GET", &card_page, null.clone()).await;
    let cards = batch["items"].as_array().unwrap();
    assert_eq!(cards.len(), 32);
    assert_eq!(batch["episodes"], json!([]));
    let selected = cards[7]["id"].as_str().unwrap();
    let set = json!([selected, "unrelated"]).to_string();
    let set_path =
        get(&[("episode", key), ("show", "Antihero"), ("ids", &set)]);
    let (status, refreshed) =
        req(&app, user, "GET", &set_path, null.clone()).await;
    assert_eq!(status, StatusCode::OK, "{refreshed}");
    assert_eq!(refreshed["items"].as_array().unwrap().len(), 1);
    assert_eq!(refreshed["items"][0]["id"], selected);
    let (_, private) =
        req(&app, "Bearer dev:b", "GET", &set_path, null.clone()).await;
    assert_eq!(private["items"], json!([]));
    for invalid in ["garbage".to_string(), json!(vec!["x"; 33]).to_string()] {
        let path =
            get(&[("episode", key), ("show", "Antihero"), ("ids", &invalid)]);
        assert_eq!(
            req(&app, user, "GET", &path, null.clone()).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    let next = batch["next"].as_str().unwrap();
    let (_, tail) = req(
        &app,
        user,
        "GET",
        &get(&[("episode", key), ("show", "Antihero"), ("after", next)]),
        null.clone(),
    )
    .await;
    let last = tail["items"].as_array().unwrap();
    assert_eq!(last.len(), 4);
    assert!(tail["next"].is_null());
    assert!(last
        .iter()
        .all(|i| !cards.iter().any(|c| c["id"] == i["id"])));
    assert_eq!(
        req(&app, user, "GET", &get(&[("episode", key)]), null.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        req(&app, user, "GET", &get(&[("after", next)]), null)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn discovery_history_scopes_cues_and_bounds_tutor_choices() {
    check_discovery_history(&InMemoryStore::default(), "a", "b").await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_discovery_history_is_scoped_and_bounded() {
    let Ok(url) = std::env::var("SAVI_TEST_DATABASE_URL") else {
        return;
    };
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    let owner = format!("discovery-{}", uuid::Uuid::new_v4());
    let other = format!("other-{owner}");
    check_discovery_history(&store, &owner, &other).await;
}

async fn check_discovery_history(
    store: &dyn savi_cloud::store::Store,
    user: &str,
    other: &str,
) {
    use savi_cloud::watch_review::{WatchAction, WatchItem};
    use serde_json::json;
    let mut base = item();
    base.as_object_mut().unwrap().extend(
        json!({
            "id":"0", "kind":"hover", "createdAtMs":0, "dueAtMs":0,
            "dismissed":false, "state":"candidate",
        })
        .as_object()
        .unwrap()
        .clone(),
    );
    let mut row: WatchItem = serde_json::from_value(base).unwrap();
    for i in 0..105 {
        row.id = i.to_string();
        row.focus = format!("Word {i}");
        row.created_at_ms = i;
        row.line_start_ms = i * 100;
        store.watch_review_save(user, row.clone()).await.unwrap();
    }
    row.id = "untimed".into();
    row.text_timing = "untimed".into();
    row.line_text = "雨 だ".into();
    row.line_start_ms = 98_765;
    row.created_at_ms = 110;
    store.watch_review_save(user, row.clone()).await.unwrap();
    row.id = "elsewhere".into();
    row.episode_id = "another".into();
    row.text_timing = "timed".into();
    row.focus = "other show".into();
    row.created_at_ms = 111;
    store.watch_review_save(user, row.clone()).await.unwrap();
    row.lang = "es".into();
    row.id = "other-language".into();
    row.focus = "Spanish".into();
    store.watch_review_save(user, row.clone()).await.unwrap();
    row.lang = "ja".into();
    row.focus = "private".into();
    store.watch_review_save(other, row).await.unwrap();
    store
        .watch_review_action(
            user,
            WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: "104".into(),
                action: "too_hard".into(),
                at_ms: 115,
            },
            20,
        )
        .await
        .unwrap();
    let history = store
        .discovery_hovers(user, "ja", "netflix:1")
        .await
        .unwrap();
    assert_eq!(history.starts.len(), 105);
    assert!(history.starts.contains(&0) && !history.starts.contains(&98_765));
    assert_eq!(history.untimed.into_iter().collect::<Vec<_>>(), ["雨だ"]);
    assert_eq!(history.choices.len(), 100);
    assert_eq!(history.choices[0]["focus"], "other show");
    assert!(history.choices.iter().any(|v| v["feedback"] == "too_hard"));
    assert!(history.choices.iter().all(|v| v["focus"] != "Word 0"
        && v["focus"] != "Spanish"
        && v["focus"] != "private"));
    let query = |timing: &str, ms: i64, text: &str| {
        let mut data = item();
        data["textTiming"] = timing.into();
        data["lineStartMs"] = ms.into();
        data["lineText"] = text.into();
        serde_json::from_value(data).unwrap()
    };
    let timed = query("timed", 10_400, "new subtitle spelling");
    let saved = store
        .watch_review_at_source(user, &timed)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.id, "104");
    assert_eq!(saved.feedback.as_deref(), Some("too_hard"));
    assert!(store
        .watch_review_at_source(other, &timed)
        .await
        .unwrap()
        .is_none());
    let spaced = query("untimed", 98_765, "\u{3000}雨 だ\u{00a0}");
    assert_eq!(
        store
            .watch_review_at_source(user, &spaced)
            .await
            .unwrap()
            .unwrap()
            .id,
        "untimed"
    );
    let different = query("untimed", 98_765, "雨だ");
    assert!(store
        .watch_review_at_source(user, &different)
        .await
        .unwrap()
        .is_none());
    let targets = vec!["word104".into(), "private".into(), "spanish".into()];
    assert_eq!(
        store
            .discovery_focuses(user, "ja", Some(&targets))
            .await
            .unwrap(),
        ["Word 104"]
    );
}

#[tokio::test]
async fn discovery_deferred_cues_keep_their_source_identity() {
    use savi_cloud::store::Store;
    use serde_json::json;
    use sha2::{Digest, Sha256};
    let store = Arc::new(InMemoryStore::default());
    let key = |episode: &str, start: i64| {
        // Matches the durable key written by clients' older servers.
        let bytes = serde_json::to_vec(&("ja", episode, start, "")).unwrap();
        format!("decision:{:x}", Sha256::digest(bytes))
    };
    let legacy = json!({"lang":"ja","lineText":"準備する。"}).to_string();
    store
        .watch_context_put("a", &key("ep", 1000), &legacy)
        .await
        .unwrap();
    store
        .watch_context_put("a", &key("another", 3000), &legacy)
        .await
        .unwrap();
    store
        .watch_context_put("b", &key("ep", 3000), &legacy)
        .await
        .unwrap();
    let untimed = json!({"lang":"ja","episodeId":"ep","textTiming":"untimed",
        "lineText":" 掃除 する。"})
    .to_string();
    store
        .watch_context_put("a", "decision:manual", &untimed)
        .await
        .unwrap();
    let foreign = json!({"lang":"es","episodeId":"ep","textTiming":"untimed",
        "lineText":"準備する。"})
    .to_string();
    store
        .watch_context_put("a", "decision:foreign", &foreign)
        .await
        .unwrap();
    let fake = Arc::new(savi_cloud::ai::FakeLlm::default().with_chat(
        "episode-discovery-openrouter",
        Ok(r#"{"picks":[],"summary":"None"}"#),
    ));
    let app = app_with_store(
        store,
        Some(savi_cloud::ai::AiState::from_parts(
            vec![savi_cloud::ai::ChatProvider::new(
                "openrouter",
                false,
                "openrouter/free",
            )],
            vec![],
            fake.clone(),
        )),
    );
    req(
        &app,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviEpisodeDiscoveries",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let (status, body) = req(
        &app,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review/discover",
        json!({
            "lang":"ja","episodeId":"ep","watchedStartsMs":[1000,3000,5000],
            "subtitles":concat!(
                "1\n00:00:01,000 --> 00:00:02,000\n準備する。\n\n",
                "2\n00:00:03,000 --> 00:00:04,000\n準備する。\n\n",
                "3\n00:00:05,000 --> 00:00:06,000\n掃除する。\n",
            ),
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let inputs = fake.chat_inputs();
    assert_eq!(inputs.len(), 1);
    let sent: serde_json::Value =
        serde_json::from_str(&inputs[0][1].content).unwrap();
    let candidates = sent["candidates"].as_array().unwrap();
    assert!(!candidates.is_empty());
    assert!(candidates.iter().all(|v| v["lineIndices"] == json!([1])));
}
