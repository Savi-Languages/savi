use super::fixtures::{app, app_with_ai, app_with_store, item, req};
use super::*;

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
