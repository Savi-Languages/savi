#[cfg(feature = "postgres")]
mod review_database;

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
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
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

#[cfg(feature = "postgres")]
#[test]
#[should_panic(expected = "Use a plain fixture URL")]
fn fixture_rejects_database_overrides_before_connecting() {
    review_database::fixture_url(
        "postgres://127.0.0.1/savi_feature_test?dbname=other",
    );
}

#[cfg(feature = "postgres")]
async fn migrated_test_store() -> Option<(String, savi_cloud::store::PgStore)> {
    let url = match review_database::isolated_database_url().await {
        Ok(fresh) => fresh,
        Err(std::env::VarError::NotPresent) => {
            let url = std::env::var("SAVI_TEST_DATABASE_URL").ok()?;
            let parsed = review_database::fixture_url(&url);
            assert_eq!(parsed.path(), "/savi_feature_test");
            url
        }
        Err(_) => panic!("Invalid Review fixture configuration"),
    };
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    Some((url, store))
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn local_postgres_preserves_review_state_across_connections() {
    use savi_cloud::store::{PgStore, Store};
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let user = format!("watch-review-test-{}", uuid::Uuid::new_v4());
    let value = savi_cloud::watch_review::WatchItem {
        bookmarked: None,
        text_timing: "timed".into(),
        learning_point: None,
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

    let mut point = value;
    point.id = "prepared".into();
    point.focus = " ".into();
    let meaning = format!("a\0\u{1}{}", "本".repeat(130));
    point.learning_point = Some(savi_cloud::review_pipeline::Point {
        id: "test-point".into(),
        term: "本".into(),
        meaning: meaning.clone(),
        forms: vec!["本".into()],
    });
    fresh.watch_review_save(&user, point).await.unwrap();
    fresh
        .watch_review_action(
            &user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: "prepared".into(),
                action: "already_known".into(),
                at_ms: 20000,
            },
            3,
        )
        .await
        .unwrap()
        .unwrap();
    let profile = fresh.review_profile(&user).await.unwrap();
    assert_eq!(profile["recordCount"], 1);
    assert_eq!(profile["sample"][0]["forms"][0], "本");
    assert_eq!(
        profile["sample"][0]["meaning"],
        meaning.chars().take(128).collect::<String>()
    );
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
        serde_json::json!({"rating":"good","actionId":uuid::Uuid::new_v4()}),
    )
    .await;
    assert!(
        rated["dueAtMs"].as_i64().unwrap()
            > targets[0]["dueAtMs"].as_i64().unwrap()
    );
    let (status, visible) =
        req(&a, "Bearer dev:a", "GET", &path, serde_json::Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        visible["focuses"],
        serde_json::json!(["検察官", "義務付ける"])
    );
    assert_eq!(
        req(&a, "Bearer dev:b", "GET", &path, serde_json::Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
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
async fn a_second_word_does_not_correct_the_original_learning_point() {
    use savi_cloud::store::Store;
    use serde_json::json;

    let store = Arc::new(InMemoryStore::default());
    let a = app_with_store(store.clone(), None);
    let user = "Bearer dev:a";
    let mut parent = item();
    parent["id"] = "parent".into();
    parent["createdAtMs"] = 1.into();
    parent["dueAtMs"] = 1.into();
    parent["dismissed"] = false.into();
    parent["learningPoint"] = json!({
        "id": "original",
        "term": "手間取る",
        "meaning": "take time",
        "forms": ["手間取る", "手間取った"]
    });
    store
        .watch_review_save("a", serde_json::from_value(parent).unwrap())
        .await
        .unwrap();
    let (status, result) = req(
        &a,
        user,
        "POST",
        "/v2/watch-review/parent/targets",
        json!({"targets": [
            {"quote": "手間取った", "focus": "手間取る"},
            {"quote": "準備", "focus": "準備"}
        ]}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let items = &result["items"];
    assert_eq!(items[0]["learningPoint"]["id"], "original");
    let child = &items[1];
    assert_eq!(child["focus"], "準備");
    assert!(child["learningPoint"].is_null());
    assert_eq!(child["lineText"], items[0]["lineText"]);
    let path = format!("/v2/watch-review/{}", child["id"].as_str().unwrap());
    for rating in ["already_known", "undo_known"] {
        let id = uuid::Uuid::new_v4().to_string();
        let action = json!({"rating": rating, "actionId": id});
        let (status, rated) = req(&a, user, "PUT", &path, action).await;
        assert_eq!(status, StatusCode::OK, "{rated}");
        let rows = store.watch_review_list("a").await.unwrap();
        assert!(rows.iter().any(|i| i.id == "parent"));
        assert_eq!(
            rated["feedback"] == "already_known",
            rating == "already_known"
        );
        let (_, actions, _) = store.streams("a", "ja").await.unwrap();
        let event = actions.iter().find(|a| a.id == id).unwrap();
        assert_eq!(event.lemma, "準備");
    }
}

#[tokio::test]
async fn a_previously_selected_word_keeps_its_own_schedule_and_forms() {
    use savi_cloud::store::Store;
    use serde_json::json;

    let store = InMemoryStore::default();
    let reason = "You selected this as another unfamiliar word or \
                  expression in the sentence.";
    for (id, focus) in [("child", "準備"), ("form", "手間取った")] {
        let mut row = item();
        row["id"] = id.into();
        row["focus"] = focus.into();
        row["reason"] = reason.into();
        row["createdAtMs"] = 1.into();
        row["dueAtMs"] = 1234.into();
        row["dismissed"] = false.into();
        row["learningPoint"] = json!({
            "id": "original",
            "term": "手間取る",
            "meaning": "take time",
            "forms": ["手間取る", "手間取った"]
        });
        store
            .watch_review_save("a", serde_json::from_value(row).unwrap())
            .await
            .unwrap();
    }
    let rows = store.watch_review_list("a").await.unwrap();
    let child = rows.iter().find(|i| i.id == "child").unwrap();
    assert!(child.learning_point.is_none());
    assert_eq!(child.due_at_ms, 1234);
    let form = rows.iter().find(|i| i.id == "form").unwrap();
    assert_eq!(form.learning_point.as_ref().unwrap().id, "original");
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
        "1\n00:00:01,000 --> 00:00:02,000\n準備が必要です。\n\n",
        "2\n00:00:03,000 --> 00:00:04,000\n約束を守る。\n"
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
        "suspended":false}]}),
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
async fn review_shelf_groups_sources_and_pages_only_ready_private_items() {
    check_shelf(app(), "test-shelf").await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_review_shelf_reads_and_refreshes_private_pages() {
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let store = Arc::new(store);
    let owner = format!("shelf-{}", uuid::Uuid::new_v4());
    let app = app_with_store(store, None);
    check_shelf(app.clone(), &owner).await;

    // Mix a current capture with a library from before the shelf migration.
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
         FROM generate_series(1,4096) i",
    )
    .bind(&owner)
    .bind(seed.to_string())
    .bind(seed["dueAtMs"].as_i64().unwrap())
    .execute(&mut db)
    .await
    .unwrap();
    let path = "/v2/watch-review/episodes?lang=ja&q=cold";
    let nil = serde_json::Value::Null;
    // Another device is grading an unindexed card. The page must remain
    // readable while that writer holds its lock.
    let mut writer = db.begin().await.unwrap();
    sqlx::query(
        "SELECT id FROM watch_review WHERE user_id=$1 AND id='old-1' \
         FOR UPDATE",
    )
    .bind(&owner)
    .execute(&mut *writer)
    .await
    .unwrap();
    let (status, ready) = tokio::time::timeout(
        std::time::Duration::from_secs(25),
        req(&app, &user, "GET", path, nil.clone()),
    )
    .await
    .expect("first page waited for the writer");
    assert_eq!(status, StatusCode::OK, "{ready}");
    assert_eq!(ready["preparing"], false);
    assert_eq!(ready["items"], serde_json::json!([]));
    assert_eq!(ready["episodes"][0]["ready"], 4097);
    let action = savi_cloud::watch_review::WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: "old-1".into(),
        action: "dismiss".into(),
        at_ms: savi_core::event::now_ms(),
    };
    sqlx::query(
        "INSERT INTO watch_review_actions(user_id,id,item_id,payload)
         VALUES($1,$2,$3,$4)",
    )
    .bind(&owner)
    .bind(action.id.to_string())
    .bind(&action.item_id)
    .bind(serde_json::to_string(&action).unwrap())
    .execute(&mut *writer)
    .await
    .unwrap();
    writer.commit().await.unwrap();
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
    assert_eq!(after["episodes"][0]["ready"], 4095);
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_cold_shelf_reuses_projections_between_private_pages() {
    use serde_json::{json, Value};
    use sqlx::Connection;
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let store = Arc::new(store);
    let app = app_with_store(store, None);
    let owner = format!("cold-{}", uuid::Uuid::new_v4());
    let other = format!("cold-{}", uuid::Uuid::new_v4());
    let auth = format!("Bearer dev:{owner}");
    let other_auth = format!("Bearer dev:{other}");
    let mut source = item();
    source["kind"] = json!("bookmark");
    source["focus"] = json!("");
    let (status, seed) =
        req(&app, &auth, "POST", "/v2/watch-review", source).await;
    assert_eq!(status, StatusCode::OK, "{seed}");

    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    let mut backfill_lock = db.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(0x5341_5649_5256_5701_i64)
        .execute(&mut *backfill_lock)
        .await
        .unwrap();
    let mut fixture =
        sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    for (account, count, prefix) in [(&owner, 257, "A"), (&other, 1, "B")] {
        // The first two page results are in different id-ordered batches.
        sqlx::query(
            "INSERT INTO watch_review(user_id,id,payload,due_at_ms)
             SELECT $1, key, ($2::jsonb || jsonb_build_object(
               'id', key, 'episodeId', key, 'episodeTitle',
               'Cold ' || $5::text || ' ' || lpad(
                 (CASE WHEN i = 257 THEN 0 ELSE i END)::text, 3, '0')
             ))::text, $3
             FROM generate_series(1,$4) i
             CROSS JOIN LATERAL (SELECT 'cold-' ||
               lpad(i::text, 3, '0') AS key) k",
        )
        .bind(account)
        .bind(seed.to_string())
        .bind(seed["dueAtMs"].as_i64().unwrap())
        .bind(count)
        .bind(prefix)
        .execute(&mut fixture)
        .await
        .unwrap();
    }
    // Count bytes in legacy bodies eligible for transfer during the fallback.
    const LEGACY_BYTES: &str = "SELECT COALESCE(SUM(octet_length(payload)), 0)
         FROM watch_review WHERE user_id=$1 AND shelf->'lineStartMs' IS NULL";
    let before: i64 = sqlx::query_scalar(LEGACY_BYTES)
        .bind(&owner)
        .fetch_one(&mut fixture)
        .await
        .unwrap();
    assert!(before > 0);
    let path = "/v2/watch-review/episodes?lang=ja&q=cold&limit=1";
    let mut blocker = fixture.begin().await.unwrap();
    sqlx::query("LOCK TABLE watch_review IN SHARE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let (status, blocked) = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        req(&app, &auth, "GET", path, Value::Null),
    )
    .await
    .expect("shelf page waited for the table lock");
    assert_eq!(status, StatusCode::OK, "{blocked}");
    assert_eq!(blocked["episodes"][0]["title"], "Cold A 000");
    assert!(blocked["next"].is_string());
    let blocked_bytes: i64 = sqlx::query_scalar(LEGACY_BYTES)
        .bind(&owner)
        .fetch_one(&mut *blocker)
        .await
        .unwrap();
    assert_eq!(blocked_bytes, before);
    blocker.rollback().await.unwrap();

    let (status, first) = req(&app, &auth, "GET", path, Value::Null).await;
    assert_eq!(blocked["next"], first["next"]);
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["episodes"][0]["title"], "Cold A 000");
    assert_eq!(first["episodes"].as_array().unwrap().len(), 1);
    let after = first["next"].as_str().unwrap();
    let remaining: i64 = sqlx::query_scalar(LEGACY_BYTES)
        .bind(&owner)
        .fetch_one(&mut fixture)
        .await
        .unwrap();
    assert_eq!(remaining, 0, "legacy body bytes eligible for page two");
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("after", after)
        .finish();
    let path_after = format!("{path}&{query}");
    let (status, second) =
        req(&app, &auth, "GET", &path_after, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{second}");
    assert_eq!(second["episodes"][0]["title"], "Cold A 001");
    assert_eq!(second["episodes"].as_array().unwrap().len(), 1);
    assert_ne!(first["episodes"][0]["key"], second["episodes"][0]["key"]);

    let (status, private) =
        req(&app, &other_auth, "GET", path, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{private}");
    assert_eq!(private["episodes"][0]["title"], "Cold B 001");
    assert!(private["next"].is_null());
    backfill_lock.rollback().await.unwrap();
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn review_indexes_upgrade_without_conflating_legacy_text() {
    use savi_cloud::store::PgStore;
    use sqlx::Connection;
    let Ok(url) = review_database::isolated_database_url().await else {
        return;
    };
    let store = PgStore::connect_for_tests(&url).await.unwrap();
    store.migrate().await.unwrap();
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    // Recreate the earlier preview in this test's empty, private database.
    sqlx::raw_sql(
        "DROP INDEX watch_review_point, watch_review_source_text;
         CREATE INDEX watch_review_point ON watch_review
            (user_id,(payload::jsonb->'learningPoint'->>'id'));
         CREATE INDEX watch_review_source_text ON watch_review
            (user_id,(md5(payload::jsonb->>'lineText')));
         DELETE FROM schema_migrations WHERE name IN
            ('0041_review_index_json.sql','0042_review_point.sql',
             '0043_review_source_text.sql')",
    )
    .execute(&mut db)
    .await
    .unwrap();
    store.migrate().await.unwrap();
    let indexes: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_indexes WHERE tablename='watch_review'
         AND indexname IN ('watch_review_point','watch_review_source_text')
         AND indexdef LIKE '%review_index_json%'",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(indexes, 2);
    for (id, text) in [("nul", "a\0b"), ("literal", r"a\u0000b")] {
        sqlx::query(
            "INSERT INTO watch_review(user_id,id,payload,due_at_ms)
             VALUES ('test',$1,$2,1)",
        )
        .bind(id)
        .bind(serde_json::json!({"lineText": text}).to_string())
        .execute(&mut db)
        .await
        .unwrap();
    }
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM watch_review WHERE user_id='test'
         AND md5(public.review_index_json(payload)->>'lineText')=md5($1)
         AND public.review_index_json(payload)->>'lineText'=$1",
    )
    .bind(r"a\u0000b")
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(ids, ["literal"]);
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_legacy_capture_round_trips_text_and_finds_case_folded_titles()
{
    use serde_json::json;
    use sqlx::Connection;
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let store = Arc::new(store);
    let app = app_with_store(store, None);
    let owner = format!("unicode-{}", uuid::Uuid::new_v4());
    let auth = format!("Bearer dev:{owner}");
    let mut source = item();
    source["show"] = json!("ΝΙΚΟΣ");
    source["episodeTitle"] = json!("Before\u{1}\0after");
    source["lineText"] = json!("本\0を読む。");
    source["context"] = json!(["context\0line"]);
    source["focus"] = json!("本\0");
    let (status, saved) =
        req(&app, &auth, "POST", "/v2/watch-review", source).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["lineText"], "本\0を読む。");
    assert_eq!(saved["context"][0], "context\0line");
    assert_eq!(saved["focus"], "本\0");
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    for text in ["a\0b", r"a\u0000b", "a\u{1}b", "a\\\0b", "ab"] {
        let (encoded, plain): (String, Option<String>) = sqlx::query_as(
            "SELECT label,public.review_job_label(label) FROM \
             (SELECT public.review_index_json($1)->>'lineText' AS label) s",
        )
        .bind(json!({"lineText": text}).to_string())
        .fetch_one(&mut db)
        .await
        .unwrap();
        let expected = text
            .replace('\u{1}', "\u{1}\u{2}")
            .replace('\0', "\u{1}\u{1}");
        assert_eq!(encoded, expected);
        assert_eq!(plain.as_deref(), (!text.contains('\0')).then_some(text));
    }
    // Old captures and projections created by the initial PR must both refresh.
    sqlx::query("UPDATE watch_review SET shelf='{}'::jsonb WHERE user_id=$1")
        .bind(&owner)
        .execute(&mut db)
        .await
        .unwrap();
    let shelf = "/v2/watch-review/episodes?lang=ja";
    for q in ["ΝΙΚΟΣ", "νικος", "νικοσ"] {
        let term = url::form_urlencoded::byte_serialize(q.as_bytes())
            .collect::<String>();
        let (status, page) = req(
            &app,
            &auth,
            "GET",
            &format!("{shelf}&q={term}"),
            json!(null),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        let episode = &page["episodes"][0];
        assert_eq!(episode["title"], "Before\u{1}\0after");
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("show", episode["show"].as_str().unwrap())
            .append_pair("episode", episode["key"].as_str().unwrap())
            .finish();
        let (_, page) =
            req(&app, &auth, "GET", &format!("{shelf}&{query}"), json!(null))
                .await;
        assert_eq!(page["items"][0], saved);
    }
    let path = format!("/v2/watch-review/{}", saved["id"].as_str().unwrap());
    let (status, rated) = req(
        &app,
        &auth,
        "PUT",
        &path,
        json!({"rating":"already_known","actionId":uuid::Uuid::new_v4()}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rated}");
    assert_eq!(rated["focus"], "本\0");
    assert_eq!(rated["feedback"], "already_known");
    let (_, list) =
        req(&app, &auth, "GET", "/v2/watch-review", json!(null)).await;
    assert_eq!(list["items"][0], rated);
    let actions: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM learning_actions WHERE user_id=$1",
    )
    .bind(&owner)
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(actions, 0);
    let words: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM review_vocabulary WHERE user_id=$1",
    )
    .bind(&owner)
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(words, 0);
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
    assert_eq!(
        req(&app, user, "HEAD", shelf, null.clone()).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        req(&app, "", "HEAD", shelf, null.clone()).await.0,
        StatusCode::UNAUTHORIZED
    );
    let preflight = app
        .clone()
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri(shelf)
                .header("origin", "https://savi-languages-prod.web.app")
                .header("access-control-request-method", "HEAD")
                .header("access-control-request-headers", "authorization")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        preflight.headers()["access-control-allow-origin"],
        "https://savi-languages-prod.web.app"
    );
    assert!(preflight.headers()["access-control-allow-methods"]
        .to_str()
        .unwrap()
        .split(',')
        .any(|m| m.trim() == "HEAD"));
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
    let (_, shows) = req(
        &app,
        user,
        "GET",
        &get(&[("shows", "true"), ("limit", "1")]),
        null.clone(),
    )
    .await;
    assert_eq!(shows["shows"], json!(["Antihero"]));
    assert_eq!(shows["episodes"], json!([]));
    assert_eq!(shows["items"], json!([]));
    let after_show = shows["next"].as_str().unwrap();
    let (_, more) = req(
        &app,
        user,
        "GET",
        &get(&[("shows", "true"), ("after", after_show)]),
        null.clone(),
    )
    .await;
    assert_eq!(more["shows"].as_array().unwrap().len(), 1);
    assert!(more["next"].is_null());
    assert_eq!(
        req(
            &app,
            user,
            "GET",
            &get(&[("after", after_show)]),
            null.clone()
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (_, matched) = req(
        &app,
        user,
        "GET",
        &get(&[("shows", "true"), ("q", "S01E02")]),
        null.clone(),
    )
    .await;
    assert_eq!(matched["shows"], json!(["Antihero"]));
    let (_, private_shows) = req(
        &app,
        "Bearer dev:b",
        "GET",
        &get(&[("shows", "true")]),
        null.clone(),
    )
    .await;
    assert_eq!(private_shows["shows"], json!([]));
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
    check_untimed_shelf(&app, user).await;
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

async fn check_untimed_shelf(app: &axum::Router, user: &str) {
    use serde_json::{json, Value::Null};
    let path = "/v2/watch-review";
    let shelf = "/v2/watch-review/episodes?lang=ja";
    let mut capture = item();
    capture["kind"] = json!("bookmark");
    capture["show"] = json!("Untimed");
    capture["episodeId"] = json!("spotify:track:1234567890123456789012");
    capture["episodeTitle"] = json!("Untimed S01E01");
    capture["textTiming"] = json!("untimed");
    capture["lineStartMs"] = json!(0);
    capture["lineEndMs"] = json!(0);
    let mut ids = std::collections::HashSet::new();
    for n in 0..3 {
        capture["lineText"] = json!(format!("手間取った。{n}"));
        let (status, row) = req(app, user, "POST", path, capture.clone()).await;
        assert_eq!(status, StatusCode::OK, "{row}");
        assert!(ids.insert(row["id"].as_str().unwrap().to_owned()));
    }
    let show = format!("{shelf}&show=Untimed");
    let (_, list) = req(app, user, "GET", &show, Null).await;
    let key = list["episodes"][0]["key"].as_str().unwrap();
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("episode", key);
    let page = format!("{show}&limit=2&{}", query.finish());
    let (_, first) = req(app, user, "GET", &page, Null).await;
    let cursor = first["next"].as_str().unwrap();
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("after", cursor);
    let next = format!("{page}&{}", query.finish());
    let (_, last) = req(app, user, "GET", &next, Null).await;
    assert!(last["next"].is_null());
    for batch in [first, last] {
        for card in batch["items"].as_array().unwrap() {
            assert_eq!(card["textTiming"], "untimed");
            assert!(ids.remove(card["id"].as_str().unwrap()));
        }
    }
    assert!(ids.is_empty());
    let (_, saved) = req(app, user, "POST", path, capture.clone()).await;
    let id = saved["id"].as_str().unwrap();
    let grade =
        json!({"rating":"episode_good","actionId":uuid::Uuid::new_v4()});
    let (_, rated) =
        req(app, user, "PUT", &format!("{path}/{id}"), grade).await;
    assert_eq!(rated["schedule"]["reviews"], 1);
    let (_, duplicate) = req(app, user, "POST", path, capture).await;
    let set = json!([id]).to_string();
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("ids", &set);
    let lookup = format!("{page}&{}", query.finish());
    let (_, batch) = req(app, user, "GET", &lookup, Null).await;
    assert_eq!(duplicate["id"], id);
    assert_eq!(duplicate["textTiming"], "untimed");
    assert_eq!(duplicate["schedule"], rated["schedule"]);
    assert_eq!(duplicate["dueAtMs"], rated["dueAtMs"]);
    // Grading moves the card off the ready-only shelf until it is due.
    assert_eq!(batch["items"], json!([]));
}

#[tokio::test]
async fn untimed_text_never_shares_a_screenshot_with_a_zero_start_cue() {
    let a = app();
    let auth = "Bearer dev:a";
    let path = "/v2/watch-review";
    let image = "data:image/jpeg;base64,/9j/2Q==";
    let mut b = item();
    b["lineStartMs"] = 0.into();
    b["lineEndMs"] = 1500.into();
    b["screenshotDataUrl"] = image.into();
    let (status, timed) = req(&a, auth, "POST", path, b.clone()).await;
    assert_eq!(status, StatusCode::OK);

    b["textTiming"] = "untimed".into();
    b["lineEndMs"] = 0.into();
    assert_eq!(
        req(&a, auth, "POST", path, b.clone()).await.0,
        StatusCode::BAD_REQUEST
    );
    b.as_object_mut().unwrap().remove("screenshotDataUrl");
    let (status, untimed) = req(&a, auth, "POST", path, b).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(timed["id"], untimed["id"]);
    for (row, expected) in [(timed, Some(image)), (untimed, None)] {
        let id = row["id"].as_str().unwrap();
        let url = format!("{path}/{id}/screenshot");
        let (status, data) =
            req(&a, auth, "GET", &url, serde_json::Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(data, serde_json::json!({"dataUrl": expected}));
    }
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
    let path = format!("/v2/watch-review/{}", first["id"].as_str().unwrap());
    let listening = serde_json::json!({"rating": "listening"});
    assert_eq!(
        req(&a, "Bearer dev:a", "PUT", &path, listening).await.0,
        StatusCode::BAD_REQUEST
    );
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

#[cfg(feature = "postgres")]
fn is_watch_review_ci_database(url: &str, port: &str) -> bool {
    let Ok(port) = port.parse::<u16>() else {
        return false;
    };
    port != 0
        && url == format!("postgres://postgres:test@127.0.0.1:{port}/postgres")
}

#[cfg(feature = "postgres")]
#[test]
fn watch_review_ci_database_requires_the_configured_local_endpoint() {
    let url = "postgres://postgres:test@127.0.0.1:49152/postgres";
    assert!(is_watch_review_ci_database(url, "49152"));
    assert!(!is_watch_review_ci_database(
        "postgres://postgres:test@127.0.0.1:0/postgres",
        "0",
    ));
    for port in ["", "49153", "65536", "unexpected"] {
        assert!(!is_watch_review_ci_database(url, port), "{port:?}");
    }
    for invalid in [
        "http://postgres:test@127.0.0.1:49152/postgres",
        "postgres://postgres:test@127.0.0.1/postgres",
        "postgres://postgres:test@127.0.0.1:49152",
        "postgres://postgres@127.0.0.1:49152/postgres",
        "postgres://postgres:other@127.0.0.1:49152/postgres",
        "postgres://other:test@127.0.0.1:49152/postgres",
        "postgres://postgres:test@localhost:49152/postgres",
        "postgres://postgres:test@example.org:49152/postgres",
        "postgres://postgres:test@127.0.0.1:49152/other",
        "postgres://postgres:test@127.0.0.1:49152/postgres?sslmode=disable",
        "postgres://postgres:test@127.0.0.1:49152/postgres#test",
    ] {
        assert!(!is_watch_review_ci_database(invalid, "49152"), "{invalid}");
    }
}

#[cfg(feature = "postgres")]
#[tokio::test]
#[ignore = "requires explicit isolated PostgreSQL"]
async fn postgres_untimed_duplicate_keeps_legacy_schedule() {
    use serde_json::json;
    use sqlx::Connection;

    let url = std::env::var("SAVI_WATCH_REVIEW_TEST_DATABASE_URL")
        .expect("isolated database required");
    let port = std::env::var("SAVI_WATCH_REVIEW_TEST_PORT")
        .expect("isolated database port required");
    assert!(
        is_watch_review_ci_database(&url, &port),
        "Watch Review requires the isolated CI PostgreSQL endpoint"
    );
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    let app = app_with_store(Arc::new(store), None);
    let owner = format!("untimed-{}", uuid::Uuid::new_v4());
    let auth = format!("Bearer dev:{owner}");
    let path = "/v2/watch-review";
    let mut capture = item();
    capture["textTiming"] = json!("untimed");
    capture["lineStartMs"] = json!(0);
    capture["lineEndMs"] = json!(0);
    let (status, mut legacy) =
        req(&app, &auth, "POST", path, capture.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let mut db = sqlx::postgres::PgConnection::connect(&url).await.unwrap();
    legacy["id"] = json!("older-id");
    legacy["lineText"] = json!("\u{3000}準備に手間取った\t");
    legacy["focus"] = json!(" 手間取る ");
    legacy["meaning"] = json!("Ordinary legacy meaning");
    let due = legacy["dueAtMs"].as_i64().unwrap();
    sqlx::query(
        "UPDATE watch_review SET id='older-id', payload=$2 \
         WHERE user_id=$1",
    )
    .bind(&owner)
    .bind(legacy.to_string())
    .execute(&mut db)
    .await
    .unwrap();

    let (status, rated) = req(
        &app,
        &auth,
        "PUT",
        &format!("{path}/older-id"),
        json!({"rating":"good"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rated}");
    let (status, duplicate) =
        req(&app, &auth, "POST", path, capture.clone()).await;
    assert_eq!(status, StatusCode::OK, "{duplicate}");
    assert_eq!(duplicate["id"], "older-id");
    assert!(rated["schedule"].is_object());
    assert_eq!(duplicate["schedule"], rated["schedule"]);
    assert_eq!(duplicate["meaning"], "Ordinary legacy meaning");

    sqlx::query(
        "INSERT INTO watch_review(user_id,id,payload,due_at_ms) \
         SELECT $1, 'other-' || i, ($2::jsonb || jsonb_build_object( \
           'id','other-' || i,'episodeId','other-' || i))::text, $3 \
         FROM generate_series(1,128) i",
    )
    .bind(&owner)
    .bind(legacy.to_string())
    .bind(due)
    .execute(&mut db)
    .await
    .unwrap();
    // An undecodable action on another item trips account-wide replay.
    sqlx::query(
        "INSERT INTO watch_review_actions(user_id,id,item_id,payload) \
         SELECT $1, id::text, 'other-' || i, CASE WHEN i=128 THEN '{}' \
           ELSE jsonb_build_object('id', id, 'itemId', 'other-' || i, \
             'action', 'dismiss', 'atMs', 1)::text END \
         FROM (SELECT i, gen_random_uuid() AS id \
               FROM generate_series(1,128) i) AS history",
    )
    .bind(&owner)
    .execute(&mut db)
    .await
    .unwrap();
    let (status, after_growth) =
        req(&app, &auth, "POST", path, capture.clone()).await;
    assert_eq!(status, StatusCode::OK, "{after_growth}");
    assert_eq!(after_growth, duplicate);

    // The same legacy row can also contain a NUL in the stored JSON text.
    legacy["meaning"] = json!("Legacy\0meaning");
    sqlx::query(
        "UPDATE watch_review SET payload=$2 WHERE user_id=$1 AND id='older-id'",
    )
    .bind(&owner)
    .bind(legacy.to_string())
    .execute(&mut db)
    .await
    .unwrap();
    let (status, with_nul) = req(&app, &auth, "POST", path, capture).await;
    assert_eq!(status, StatusCode::OK, "{with_nul}");
    let mut expected = duplicate;
    expected["meaning"] = legacy["meaning"].clone();
    assert_eq!(with_nul, expected);
}

#[tokio::test]
async fn untimed_targets_share_direct_and_legacy_schedules_across_parents() {
    use savi_cloud::{store::Store, watch_review::WatchItem};
    use sha2::{Digest, Sha256};

    for legacy in [false, true] {
        let store = Arc::new(InMemoryStore::default());
        let a = app_with_store(store.clone(), None);
        let auth = "Bearer dev:a";
        let path = "/v2/watch-review";
        let line = |focus: &str| {
            let mut b = item();
            b["textTiming"] = "untimed".into();
            b["lineStartMs"] = 0.into();
            b["lineEndMs"] = 0.into();
            b["lineText"] = "猫と犬と鳥".into();
            b["focus"] = focus.into();
            b
        };
        let (status, cat) = req(&a, auth, "POST", path, line("猫")).await;
        assert_eq!(status, StatusCode::OK);
        let cat_id = cat["id"].as_str().unwrap();
        let old_key = serde_json::to_vec(&("untimed", cat_id, "犬")).unwrap();
        let legacy_id = format!("{:x}", Sha256::digest(old_key));
        let key = serde_json::to_vec(&(
            "untimed",
            "ja",
            "netflix:1",
            "猫と犬と鳥",
            "犬",
        ))
        .unwrap();
        let mut bookmark: WatchItem =
            serde_json::from_value(cat.clone()).unwrap();
        bookmark.id = format!("{:x}", Sha256::digest(key));
        bookmark.focus = "犬".into();
        bookmark.kind = "bookmark".into();
        bookmark.state = "bookmark".into();
        let bookmark_id = bookmark.id.clone();
        store.watch_review_save("a", bookmark).await.unwrap();
        if legacy {
            let mut child: WatchItem =
                serde_json::from_value(cat.clone()).unwrap();
            child.id = legacy_id.clone();
            child.focus = "犬".into();
            store.watch_review_save("a", child.clone()).await.unwrap();
            child.created_at_ms += 1;
            child.id = "later-legacy-dog".into();
            store.watch_review_save("a", child).await.unwrap();
        }
        let target =
            serde_json::json!({"targets":[{"quote":"犬","focus":"犬"}]});
        let url = format!("{path}/{cat_id}/targets");
        let (status, selected) =
            req(&a, auth, "POST", &url, target.clone()).await;
        assert_eq!(status, StatusCode::OK, "{selected}");
        let id = selected["items"][0]["id"].as_str().unwrap();
        if legacy {
            assert_eq!(id, legacy_id);
        }
        assert_ne!(id, bookmark_id);
        assert_eq!(selected["items"][0]["state"], "scheduled");
        let (status, rated) = req(
            &a,
            auth,
            "PUT",
            &format!("{path}/{id}"),
            serde_json::json!({"rating":"good"}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{rated}");
        let (_, direct) = req(&a, auth, "POST", path, line(" 犬 ")).await;
        let (_, bird) = req(&a, auth, "POST", path, line("鳥")).await;
        let url = format!("{path}/{}/targets", bird["id"].as_str().unwrap());
        let (_, other) = req(&a, auth, "POST", &url, target).await;
        for saved in [&direct, &other["items"][0]] {
            assert_eq!(saved["id"], id);
            assert_eq!(saved["dueAtMs"], rated["dueAtMs"]);
            assert_eq!(saved["schedule"], rated["schedule"]);
        }
        let mut b = line("犬");
        b["kind"] = "bookmark".into();
        let (_, kept) = req(&a, auth, "POST", path, b).await;
        assert_eq!(kept["id"], bookmark_id);
        if legacy {
            let url = format!("{path}/later-legacy-dog/targets");
            let same = serde_json::json!({
                "targets": [{"quote":"犬","focus":"犬"}]
            });
            let (status, saved) = req(&a, auth, "POST", &url, same).await;
            assert_eq!(status, StatusCode::OK, "{saved}");
            assert_eq!(saved["items"][0]["id"], id);
            assert_eq!(saved["items"][0]["schedule"], rated["schedule"]);
        }
        let total = if legacy { 5 } else { 4 };
        assert_eq!(store.watch_review_list("a").await.unwrap().len(), total);
    }
}

fn hover_app(store: Arc<InMemoryStore>) -> axum::Router {
    let completion = concat!(
        r#"{"decision":"save","category":"new_expression","focus":"～に手間取る",""#,
        r#"quote":"準備に手間取った","meaning":"Took longer than expected getting "#,
        r#"ready","reason":"Useful for explaining delays","novelty":"A "#,
        r#"reusable expression for a task that takes longer than "#,
        r#"expected","confidence":0.95,"targetLemmas":[]}"#,
    );
    let fake = savi_cloud::ai::FakeLlm::default()
        .with_chat("watch-review-openrouter", Ok(completion));
    app_with_store(
        store,
        Some(savi_cloud::ai::AiState::from_parts(
            vec![savi_cloud::ai::ChatProvider::new(
                "openrouter",
                false,
                "openrouter/free",
            )],
            vec![],
            Arc::new(fake),
        )),
    )
}

#[tokio::test]
async fn untimed_hover_retry_returns_its_assessed_card() {
    use serde_json::json;

    let a = hover_app(Arc::new(InMemoryStore::default()));
    let auth = "Bearer dev:a";
    let path = "/v2/watch-review";
    req(
        &a,
        auth,
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut direct = item();
    direct["episodeId"] = "spotify:track:1234567890123456789012".into();
    direct["textTiming"] = "untimed".into();
    direct["lineStartMs"] = 0.into();
    direct["lineEndMs"] = 0.into();
    direct["focus"] = "準備".into();
    let mut hover = direct.clone();
    let (status, explicit) = req(&a, auth, "POST", path, direct).await;
    assert_eq!(status, StatusCode::OK, "{explicit}");

    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1500.into();
    let (status, assessed) = req(&a, auth, "POST", path, hover.clone()).await;
    assert_eq!(status, StatusCode::OK, "{assessed}");
    assert_ne!(assessed["id"], explicit["id"]);
    assert_eq!(assessed["focus"], "～に手間取る");
    assert_eq!(assessed["state"], "candidate");

    let (status, retry) = req(&a, auth, "POST", path, hover).await;
    assert_eq!(status, StatusCode::OK, "{retry}");
    assert_eq!(retry, assessed);
}

#[tokio::test]
async fn untimed_hover_cannot_capture_a_different_explicit_target() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let a = hover_app(store.clone());
    let auth = "Bearer dev:a";
    let path = "/v2/watch-review";
    req(
        &a,
        auth,
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut direct = item();
    direct["textTiming"] = "untimed".into();
    direct["lineStartMs"] = 0.into();
    direct["lineEndMs"] = 0.into();
    direct["focus"] = "準備".into();
    let mut hover = direct.clone();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1500.into();
    let (status, parent) = req(&a, auth, "POST", path, hover).await;
    assert_eq!(status, StatusCode::OK, "{parent}");
    assert_eq!(parent["focus"], "～に手間取る");
    let id = parent["id"].as_str().unwrap();
    let url = format!("{path}/{id}/targets");
    let body = serde_json::json!({"targets":[{"quote":"準備","focus":"準備"}]});
    let ((status, selected), (_, saved)) = tokio::join!(
        req(&a, auth, "POST", &url, body.clone()),
        req(&a, auth, "POST", path, direct),
    );
    assert_eq!(status, StatusCode::OK, "{selected}");
    let child = &selected["items"][0];
    assert_ne!(child["id"], id);
    assert_eq!(child["focus"], "準備");
    assert_eq!(child["state"], "scheduled");
    assert_eq!(child["id"], saved["id"]);
    let (_, retry) = req(&a, auth, "POST", &url, body).await;
    assert_eq!(retry["items"][0]["id"], child["id"]);
    let (_, actions, _) = store.streams("a", "ja").await.unwrap();
    assert_eq!(actions.len(), 1);
    assert_eq!(actions[0].lemma, "準備");
    let rows = store.watch_review_list("a").await.unwrap();
    assert_eq!(rows.len(), 2);
    let original = rows.iter().find(|r| r.id == id).unwrap();
    assert_eq!(original.focus, "～に手間取る");
}

#[tokio::test]
async fn savi_owned_vocabulary_blocks_legacy_snapshot_discoveries() {
    let a = app();
    for key in ["saviEpisodeDiscoveries", "saviBackgroundReview"] {
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            &format!("/v2/settings/{key}"),
            serde_json::json!({"value":true,"updatedAtMs":1}),
        )
        .await;
    }
    let (_, result) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review/discover",
        serde_json::Value::Null,
    )
    .await;
    assert_eq!(result["enabled"], false);
    let input = serde_json::json!({
        "lang":"ja",
        "episodeId":"test",
        "subtitles":"1\n00:00:01,000 --> 00:00:02,000\n食べました\n",
        "watchedStartsMs":[1000]
    });
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review/discover",
            input
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn one_time_baseline_accepts_realistic_size_and_stops_recurring_anki() {
    use serde_json::json;
    let a = app();
    let records: Vec<_> = (0..1200)
        .map(|n| {
            json!({
                "id":format!("seed:{n}"),
                "forms":[format!("語{n}")],
                "meaning":"x".repeat(2000),
                "source":"confirmed",
                "points":[]
            })
        })
        .collect();
    let body = json!({"records":records});
    let path = "/v2/watch-review/baseline";
    assert_eq!(
        req(&a, "", "PUT", path, body.clone()).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, result) =
        req(&a, "Bearer dev:a", "PUT", path, body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["imported"], true);
    assert_eq!(
        req(&a, "Bearer dev:a", "PUT", path, body).await.1["imported"],
        false
    );
    let snapshot = json!({"lang":"ja","observedAtMs":1,"entries":[]});
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "PUT",
            "/v2/watch-review/knowledge",
            snapshot
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (_, settings) =
        req(&a, "Bearer dev:a", "GET", "/v2/settings", json!(null)).await;
    assert_eq!(
        settings["settings"]["saviVocabularyBootstrapped"]["value"],
        true
    );
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1800.into();
    let (status, result) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        result["error"].as_str().unwrap().contains("paused"),
        "never resume the legacy selector after bootstrap"
    );
}

#[tokio::test]
async fn conditional_review_read_omits_history_and_invalidates_on_action() {
    let store = Arc::new(InMemoryStore::default());
    let a = app_with_store(store.clone(), None);
    let (_, initial) = req(
        &a,
        "Bearer dev:a",
        "GET",
        "/v2/watch-review",
        serde_json::Value::Null,
    )
    .await;
    let old = initial["revision"].as_str().unwrap();
    let path = format!("/v2/watch-review?previous={old}");
    let (_, unchanged) =
        req(&a, "Bearer dev:a", "GET", &path, serde_json::Value::Null).await;
    assert!(unchanged.get("items").is_none());
    assert!(unchanged.get("aiDecisions").is_none());
    let before = store.review_snapshot_reads();
    let mut bytes = 0;
    for _ in 0..240 {
        let (_, body) =
            req(&a, "Bearer dev:a", "GET", &path, serde_json::Value::Null)
                .await;
        bytes += body.to_string().len();
    }
    assert_eq!(
        store.review_snapshot_reads(),
        before,
        "an hour of 15-second polling must not fetch history"
    );
    assert!(
        bytes < 256_000,
        "unchanged Review responses exceeded 256 KB/hour: {bytes}"
    );
    println!(
        "240 unchanged Review polls: {bytes} response bytes, zero history \
         reads"
    );

    req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    let (_, changed) =
        req(&a, "Bearer dev:a", "GET", &path, serde_json::Value::Null).await;
    assert_ne!(changed["revision"], initial["revision"]);
    assert!(!changed["items"].as_array().unwrap().is_empty());
    assert_ne!(
        req(
            &a,
            "Bearer dev:b",
            "GET",
            "/v2/watch-review",
            serde_json::Value::Null
        )
        .await
        .1["revision"],
        changed["revision"]
    );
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

#[tokio::test]
async fn adversarial_hover_after_bookmark_must_remain_distinct() {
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
    let mut bookmark = item();
    bookmark["kind"] = "bookmark".into();
    bookmark["focus"] = "".into();
    let (status, saved_bookmark) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", bookmark).await;
    assert_eq!(status, StatusCode::OK);
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["focus"] = "".into();
    hover["dwellMs"] = 1500.into();
    let (status, saved_hover) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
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
async fn resaving_legacy_items_preserves_identity_and_schedule() {
    use savi_cloud::store::Store;
    use sha2::{Digest, Sha256};
    for kind in ["learn", "refresh", "bookmark"] {
        let store = Arc::new(InMemoryStore::default());
        let a = app_with_store(store.clone(), None);
        let mut input = item();
        input["kind"] = kind.into();
        if kind == "bookmark" {
            input["focus"] = "".into();
        }
        let (_, value) = req(
            &app(),
            "Bearer dev:a",
            "POST",
            "/v2/watch-review",
            input.clone(),
        )
        .await;
        let mut old: savi_cloud::watch_review::WatchItem =
            serde_json::from_value(value).unwrap();
        old.id = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(
                    "ja",
                    "netflix:1",
                    2000,
                    input["focus"].as_str().unwrap()
                ))
                .unwrap()
            )
        );
        old.due_at_ms = 123456789;
        old.dismissed = true;
        store.watch_review_save("a", old.clone()).await.unwrap();
        let (status, saved) =
            req(&a, "Bearer dev:a", "POST", "/v2/watch-review", input).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(saved["id"], old.id, "legacy {kind} identity");
        assert_eq!(saved["dueAtMs"], old.due_at_ms);
        assert_eq!(saved["dismissed"], true);
        assert_eq!(store.watch_review_list("a").await.unwrap().len(), 1);
    }
}

#[tokio::test]
async fn direct_save_and_selected_target_share_learning_identity() {
    let a = app();
    let mut parent = item();
    parent["kind"] = "bookmark".into();
    parent["focus"] = "".into();
    let (_, saved) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", parent).await;
    let path =
        format!("/v2/watch-review/{}/targets", saved["id"].as_str().unwrap());
    let body = serde_json::json!({
        "targets":[{"quote":"手間取った","focus":"手間取る"}]
    });
    let (status, selected) = req(&a, "Bearer dev:a", "POST", &path, body).await;
    assert_eq!(status, StatusCode::OK);
    let (_, direct) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    assert_eq!(selected["items"][0]["id"], direct["id"]);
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
async fn legacy_hover_is_reused_but_does_not_swallow_a_bookmark() {
    use savi_cloud::store::Store;
    use sha2::{Digest, Sha256};
    let store = Arc::new(InMemoryStore::default());
    let a = app_with_store(store.clone(), None);
    let (_, value) =
        req(&app(), "Bearer dev:a", "POST", "/v2/watch-review", item()).await;
    let mut old: savi_cloud::watch_review::WatchItem =
        serde_json::from_value(value).unwrap();
    old.id = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&("ja", "netflix:1", 2000, "")).unwrap()
        )
    );
    old.kind = "hover".into();
    old.dismissed = true;
    store.watch_review_save("a", old.clone()).await.unwrap();
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let mut input = item();
    input["kind"] = "bookmark".into();
    input["focus"] = "".into();
    let (status, bookmark) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review",
        input.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(bookmark["id"], old.id);
    input["kind"] = "hover".into();
    input["dwellMs"] = 1600.into();
    let (status, hover) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", input).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(hover["id"], old.id);
    assert_eq!(hover["dismissed"], true);
    assert_eq!(store.watch_review_list("a").await.unwrap().len(), 2);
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

#[tokio::test]
async fn hover_pending_decisions_keep_the_legacy_key_and_retry_deadline() {
    use savi_cloud::store::Store;
    use sha2::{Digest, Sha256};
    let store = Arc::new(InMemoryStore::default());
    let a = app_with_store(store.clone(), None);
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    let id = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&("ja", "netflix:1", 2000, "")).unwrap()
        )
    );
    let mut bookmark = item();
    bookmark["kind"] = "bookmark".into();
    bookmark["focus"] = "".into();
    let (_, value) =
        req(&app(), "Bearer dev:a", "POST", "/v2/watch-review", bookmark).await;
    let mut old: savi_cloud::watch_review::WatchItem =
        serde_json::from_value(value).unwrap();
    old.id = id.clone();
    store.watch_review_save("a", old).await.unwrap();
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1600.into();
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
    let key = format!("decision:{id}");
    let raw = store
        .watch_context_get("a", &key)
        .await
        .unwrap()
        .expect("legacy cache identity");
    let mut decision: serde_json::Value = serde_json::from_str(&raw).unwrap();
    decision["retryAtMs"] = (savi_core::event::now_ms() + 400000).into();
    let raw = decision.to_string();
    store.watch_context_put("a", &key, &raw).await.unwrap();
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
    assert_eq!(
        store.watch_context_get("a", &key).await.unwrap().unwrap(),
        raw
    );
    decision["status"] = "skipped".into();
    store
        .watch_context_put("a", &key, &decision.to_string())
        .await
        .unwrap();
    let (status, value) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["decision"], "skipped");
}

#[tokio::test]
async fn focused_legacy_bookmark_never_absorbs_learning_or_picker_retries() {
    use savi_cloud::store::Store;
    use sha2::{Digest, Sha256};
    let store = Arc::new(InMemoryStore::default());
    let a = app_with_store(store.clone(), None);
    let path = "/v2/watch-review";
    let mut bookmark = item();
    bookmark["kind"] = "bookmark".into();
    let (_, value) =
        req(&app(), "Bearer dev:a", "POST", path, bookmark.clone()).await;
    let mut old: savi_cloud::watch_review::WatchItem =
        serde_json::from_value(value).unwrap();
    let key =
        serde_json::to_vec(&("ja", "netflix:1", 2000, "手間取る")).unwrap();
    old.id = format!("{:x}", Sha256::digest(key));
    old.dismissed = true;
    store.watch_review_save("a", old.clone()).await.unwrap();
    let picker = format!("{path}/{}/targets", old.id);
    let (_, direct) = req(&a, "Bearer dev:a", "POST", path, item()).await;
    assert_eq!(direct["state"], "scheduled");
    assert_ne!(direct["id"], old.id);
    for _ in 0..2 {
        let body = serde_json::json!({
            "targets":[{"quote":"手間取った","focus":" 手間取る "}]
        });
        let (status, selection) =
            req(&a, "Bearer dev:a", "POST", &picker, body).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(selection["items"][0]["id"], direct["id"]);
        let mut refresh = item();
        refresh["kind"] = "refresh".into();
        let (_, saved) = req(&a, "Bearer dev:a", "POST", path, refresh).await;
        assert_eq!(saved["id"], direct["id"]);
        assert_eq!(saved["dueAtMs"], direct["dueAtMs"]);
        assert_eq!(saved["dismissed"], false);
    }
    let (_, saved) = req(&a, "Bearer dev:a", "POST", path, bookmark).await;
    assert_eq!(saved["id"], old.id);
    assert_eq!(saved["dismissed"], true);
    assert_eq!(store.watch_review_list("a").await.unwrap().len(), 2);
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

#[tokio::test]
async fn word_history_is_scoped_bounded_and_omits_raw_sources() {
    use savi_core::encounter::TokenEncounter;
    use savi_core::review::{Direction, ReviewEvent};
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:alice";
    let rows: Vec<_> = (0..105)
        .map(|i| {
            let mut e = TokenEncounter::new(
                "ja",
                "声",
                Some("chat:spoken:private-id".into()),
            );
            e.occurred_at_ms = i;
            e
        })
        .collect();
    let rating =
        ReviewEvent::new("ja", "声", "voice", Direction::Production, 3);
    let batch = json!({"encounters":rows,"reviews":[rating]});
    assert_eq!(
        req(&a, user, "POST", "/v2/events", batch).await.0,
        StatusCode::OK
    );
    let path = "/v2/words/ja/history";
    let query = json!({"term":"声"});
    let (status, result) = req(&a, user, "POST", path, query.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let events = result["events"].as_array().unwrap();
    assert_eq!(events.len(), 101);
    assert_eq!(events[0]["kind"], "reply");
    assert_eq!(events[0]["at"], 104);
    assert_eq!(events[100]["rating"], 3);
    assert!(!result.to_string().contains("private-id"));
    for (account, route) in
        [("Bearer dev:bob", path), (user, "/v2/words/es/history")]
    {
        let (_, empty) = req(&a, account, "POST", route, query.clone()).await;
        assert_eq!(empty["events"], json!([]));
    }
}

#[tokio::test]
async fn episode_recall_is_private_immutable_and_listening_first() {
    use serde_json::json;
    let a = app();
    let path = format!("/v2/episode-recall/{}", "a".repeat(64));
    let base = json!({"slot":0,"anchor":10,"at":10,
        "samples":[{"cue":4,"reading":5500}]});
    let post = |user: &'static str, b| req(&a, user, "POST", &path, b);
    let mut forged = base.clone();
    forged["text"] = json!("transcript");
    assert!(!post("Bearer dev:a", forged).await.0.is_success());
    let (_, first) = post("Bearer dev:a", base.clone()).await;
    assert_eq!(first[0]["samples"][0]["reading"], 5500);
    let mut other = base.clone();
    other["samples"][0]["reading"] = json!(3100);
    assert_eq!(post("Bearer dev:a", other.clone()).await.1, first);
    assert_eq!(
        post("Bearer dev:b", other).await.1[0]["samples"][0]["reading"],
        3100
    );
    let answer =
        |slot, hit| json!({"slot":slot,"at":12,"anchor":10,"result":hit});
    assert_eq!(
        post("Bearer dev:a", answer(2, true)).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post("Bearer dev:a", answer(1, false)).await.1[1]["result"],
        false
    );
    assert_eq!(
        post("Bearer dev:a", answer(1, true)).await.1[1]["result"],
        false
    );
    // A second offline device heard it earlier and had already read it
    // when the first device won the listening slot.
    let mut earlier = answer(2, true);
    earlier["at"] = json!(11);
    let (_, both) = post("Bearer dev:a", earlier).await;
    assert_eq!(both[1]["at"], 12);
    assert_eq!(both[2]["at"], 11);
    assert_eq!(both[2]["result"], true);
    assert_eq!(
        post("Bearer dev:b", base).await.1.as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn personal_stats_separate_bookmarks_from_due_and_omit_content() {
    use serde_json::{json, Value::Null};
    let app = app();
    let user = "Bearer dev:stats";
    let mut i = item();
    i["bookmarked"] = false.into();
    let (_, first) = req(&app, user, "POST", "/v2/watch-review", i).await;
    let url = "/v2/stats/personal?lang=ja&fromMs=0&toMs=82800000";
    let (_, stats) = req(&app, user, "GET", url, Null).await;
    assert_eq!(stats["saved"], 0);
    assert_eq!(stats["due"], 1);
    assert_eq!(stats["measuredMs"], 0);
    let edit = format!("/v2/watch-review/{}", first["id"].as_str().unwrap());
    req(&app, user, "PUT", &edit, json!({"rating":"save_bookmark"})).await;
    let (_, mine) = req(&app, user, "GET", url, Null).await;
    assert_eq!(mine["saved"], 1);
    assert_eq!(mine["due"], 1);
    assert!(!mine.to_string().contains("手間"));
    let (_, other) = req(&app, "Bearer dev:other", "GET", url, Null).await;
    assert_eq!(other["saved"], 0);
    assert_eq!(other["due"], 0);
    let (_, es) = req(&app, user, "GET", &url.replace("ja", "es"), Null).await;
    assert_eq!(es["saved"], 0);
    assert_eq!(
        req(&app, user, "GET", &url.replace("82800000", "0"), Null)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn word_history_includes_verified_inflections() {
    use savi_core::encounter::TokenEncounter;
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:learner";
    let rows: Vec<_> = ["食べた", "飲んだ", "食器"]
        .iter()
        .map(|s| TokenEncounter::new("ja", *s, Some("reader:listen".into())))
        .collect();
    let batch = json!({"encounters":rows});
    assert_eq!(
        req(&a, user, "POST", "/v2/events", batch).await.0,
        StatusCode::OK
    );
    let path = "/v2/words/ja/history";
    let (_, body) = req(&a, user, "POST", path, json!({"term":"食べる"})).await;
    let events = body["events"].as_array().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], rows[0].id);
    assert_eq!(events[0]["kind"], "listening");
}
