use super::fixtures::{app, app_with_store, item, req};
use super::*;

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
