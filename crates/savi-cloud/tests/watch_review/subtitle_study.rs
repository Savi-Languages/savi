use super::fixtures::{app, item, req};
use axum::{http::StatusCode, Router};
use serde_json::{json, Value};
use uuid::Uuid;

const ROOT: &str = "/v2/watch-review";
const SHELF: &str = "/v2/watch-review/episodes?lang=ja&all=true";

async fn select(app: &Router, user: &str, at: i64, lang: &str) -> String {
    let mut data = item();
    data["lang"] = json!(lang);
    data["kind"] = json!("bookmark");
    data["reason"] = json!("Saved while watching");
    data["bookmarked"] = json!(false);
    data["lineStartMs"] = json!(at);
    data["lineEndMs"] = json!(at + 1500);
    let (status, row) = req(app, user, "POST", ROOT, data).await;
    assert_eq!(status, StatusCode::OK, "{row}");
    assert_eq!(row["lineStartMs"], at);
    row["id"].as_str().unwrap().to_owned()
}

async fn apply(
    app: &Router,
    user: &str,
    id: &str,
    rating: &str,
    action: Uuid,
    expected: StatusCode,
) -> Value {
    let body = json!({"rating": rating, "actionId": action});
    let path = format!("{ROOT}/{id}");
    let (status, row) = req(app, user, "PUT", &path, body).await;
    assert_eq!(status, expected, "{row}");
    row
}

async fn shelf(app: &Router, user: &str) -> Value {
    let (status, data) = req(app, user, "GET", SHELF, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{data}");
    data["episodes"].clone()
}

async fn practice_item(app: &Router, user: &str) -> Value {
    let groups = shelf(app, user).await;
    assert_eq!(groups[0]["ready"], 1, "{groups}");
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("show", "Show")
        .append_pair("episode", groups[0]["key"].as_str().unwrap())
        .finish();
    let path = format!("{SHELF}&{query}");
    let (status, data) = req(app, user, "GET", &path, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{data}");
    assert_eq!(data["items"].as_array().unwrap().len(), 1);
    data["items"][0].clone()
}

async fn interrupted(app: &Router) {
    let user = format!("Bearer dev:subtitle-{}", Uuid::new_v4());
    let saved = format!("{ROOT}?saved=true");
    let ok = StatusCode::OK;
    let id = select(app, &user, 18000, "ja").await;
    // A dropped PUT must not make the POST placeholder practice-ready.
    assert_eq!(shelf(app, &user).await, json!([]));
    let (_, rows) = req(app, &user, "GET", &saved, Value::Null).await;
    assert_eq!(rows["items"], json!([]));
    let new_id = Uuid::new_v4;
    apply(app, &user, &id, "save_bookmark", new_id(), ok).await;
    let saved_item = practice_item(app, &user).await;
    assert_eq!(saved_item["id"], id);
    assert_eq!(saved_item["bookmarked"], true);
    apply(app, &user, &id, "remove_bookmark", new_id(), ok).await;
    assert_eq!(shelf(app, &user).await, json!([]));
    assert_eq!(id, select(app, &user, 18000, "ja").await);
    let receipt = new_id();
    let row = apply(app, &user, &id, "admit", receipt, ok).await;
    assert_eq!(row["state"], "scheduled");
    let replay = apply(app, &user, &id, "admit", receipt, ok).await;
    assert_eq!(replay["admittedAtMs"], row["admittedAtMs"]);
    assert_eq!(replay["dueAtMs"], row["dueAtMs"]);
    assert_eq!(practice_item(app, &user).await["bookmarked"], false);
    let (_, rows) = req(app, &user, "GET", &saved, Value::Null).await;
    assert_eq!(rows["items"], json!([]));
}

async fn known_at_another_cue(app: &Router) {
    let user = format!("Bearer dev:subtitle-{}", Uuid::new_v4());
    let other = format!("Bearer dev:subtitle-{}", Uuid::new_v4());
    let ok = StatusCode::OK;
    let new_id = Uuid::new_v4;
    let a = select(app, &user, 2000, "ja").await;
    apply(app, &user, &a, "already_known", new_id(), ok).await;
    let b = select(app, &user, 18000, "ja").await;
    assert_ne!(a, b);
    let conflict = StatusCode::CONFLICT;
    let result = apply(app, &user, &b, "admit", new_id(), conflict).await;
    assert_eq!(result["code"], "watch_already_known");
    let mark = apply(app, &user, &b, "save_bookmark", new_id(), ok).await;
    assert_eq!(mark["bookmarked"], true);
    assert_eq!(mark["state"], "bookmark");
    assert!(mark["admittedAtMs"].is_null());
    assert_eq!(shelf(app, &user).await, json!([]));
    // Another learner and a different target language stay independent.
    for (owner, lang) in [(&other, "ja"), (&user, "es")] {
        let id = select(app, owner, 18000, lang).await;
        let row = apply(app, owner, &id, "admit", new_id(), ok).await;
        assert_eq!(row["state"], "scheduled");
    }
    apply(app, &user, &a, "undo_known", new_id(), ok).await;
    let admitted = apply(app, &user, &b, "admit", new_id(), ok).await;
    assert_eq!(admitted["state"], "scheduled");
    assert_eq!(admitted["bookmarked"], true);
}

async fn known_after_admission(app: &Router) {
    let user = format!("Bearer dev:subtitle-{}", Uuid::new_v4());
    let ok = StatusCode::OK;
    let conflict = StatusCode::CONFLICT;
    let receipt = Uuid::new_v4();
    let b = select(app, &user, 18000, "ja").await;
    let scheduled = apply(app, &user, &b, "admit", receipt, ok).await;
    let a = select(app, &user, 2000, "ja").await;
    apply(app, &user, &a, "already_known", Uuid::new_v4(), ok).await;
    assert_eq!(shelf(app, &user).await, json!([]));
    let fresh = Uuid::new_v4();
    for id in [fresh, receipt] {
        let result = apply(app, &user, &b, "admit", id, conflict).await;
        assert_eq!(result["code"], "watch_already_known");
    }
    let reused = apply(app, &user, &a, "admit", receipt, conflict).await;
    assert_ne!(reused["code"], "watch_already_known");
    apply(app, &user, &a, "undo_known", Uuid::new_v4(), ok).await;
    for id in [receipt, fresh] {
        let current = apply(app, &user, &b, "admit", id, ok).await;
        assert_eq!(current, scheduled);
    }
}

#[tokio::test]
async fn missing_subtitle_put_does_not_start_practice() {
    interrupted(&app()).await;
}

#[tokio::test]
async fn known_subtitle_cannot_return_to_review_from_a_different_cue() {
    let app = app();
    known_at_another_cue(&app).await;
    known_after_admission(&app).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_retries_and_known_subtitles_match_memory() {
    use super::fixtures::app_with_store;
    use super::postgres_state::migrated_test_store;
    let Some((_, store)) = migrated_test_store().await else {
        return;
    };
    let app = app_with_store(std::sync::Arc::new(store), None);
    interrupted(&app).await;
    known_at_another_cue(&app).await;
    known_after_admission(&app).await;
}
