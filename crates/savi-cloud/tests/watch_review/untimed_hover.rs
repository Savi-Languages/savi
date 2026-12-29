use super::fixtures::{app_with_store, item, req};
use super::*;

pub(super) fn hover_app(store: Arc<InMemoryStore>) -> axum::Router {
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
