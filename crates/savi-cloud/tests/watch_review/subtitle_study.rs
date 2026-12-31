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

async fn offline_grades(app: &Router) {
    let user = format!("Bearer dev:grades-{}", Uuid::new_v4());
    let ok = StatusCode::OK;
    let conflict = StatusCode::CONFLICT;
    let scheduled = select(app, &user, 3000, "ja").await;
    let receipt = Uuid::new_v4();
    let miss = "episode_again";
    let first = apply(app, &user, &scheduled, miss, receipt, ok).await;
    let admitted = first["admittedAtMs"].as_i64().unwrap();
    assert_eq!(first["dueAtMs"], admitted + 600_000);
    assert!(first["schedule"].is_object());
    let encounter = json!({"encounters":[{
        "id":receipt, "lang":"ja", "surface":"手間取る",
        "encounterContext":"bare", "source":"review:episode",
        "occurredAtMs":admitted, "createdAtMs":admitted
    }]});
    for stored in [1, 0] {
        let (status, result) =
            req(app, &user, "POST", "/v2/events", encounter.clone()).await;
        assert_eq!(status, ok, "{result}");
        assert_eq!(result["stored"], stored);
    }
    let marked = select(app, &user, 7000, "ja").await;
    let peer = select(app, &user, 18000, "ja").await;
    let new_id = Uuid::new_v4;
    apply(app, &user, &marked, "already_known", new_id(), ok).await;
    let replay = apply(app, &user, &scheduled, miss, receipt, ok).await;
    assert_eq!(replay, first);
    let delayed = new_id();
    for (id, grade, action) in [
        (&scheduled, "good", delayed),
        (&scheduled, "episode_easy", new_id()),
        (&peer, "episode_hard", new_id()),
        (&marked, "episode_again", new_id()),
    ] {
        let row = apply(app, &user, id, grade, action, conflict).await;
        assert_eq!(row["code"], "watch_already_known");
    }
    let (_, rows) = req(
        app,
        &user,
        "GET",
        "/v2/watch-review?known=true",
        Value::Null,
    )
    .await;
    assert_eq!(rows["items"][0]["id"], marked);
    let es = select(app, &user, 3000, "es").await;
    apply(app, &user, &es, "episode_easy", new_id(), ok).await;
    apply(app, &user, &marked, "undo_known", new_id(), ok).await;
    let corrected = apply(app, &user, &scheduled, "good", delayed, ok).await;
    assert_ne!(corrected["schedule"], first["schedule"]);
    let retried = apply(app, &user, &scheduled, "good", delayed, ok).await;
    assert_eq!(retried, corrected);
}

#[tokio::test]
async fn offline_grades_respect_known_and_preserve_receipts() {
    offline_grades(&app()).await;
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

async fn reopened_known(store: std::sync::Arc<dyn savi_cloud::store::Store>) {
    use super::fixtures::app_with_store;
    let owner = format!("sv90-{}", Uuid::new_v4());
    let user = format!("Bearer dev:{owner}");
    let other = format!("Bearer dev:sv90-{}", Uuid::new_v4());
    let path = format!("{ROOT}?known=true");
    let id = Uuid::new_v4().to_string();
    let mut point = item();
    point["id"] = json!(id);
    point["createdAtMs"] = json!(1);
    point["dueAtMs"] = json!(2);
    point["lineEndMs"] = json!(3500);
    point["dismissed"] = json!(false);
    point["state"] = json!("scheduled");
    point["admittedAtMs"] = json!(1);
    point["bookmarked"] = json!(false);
    point["learningPoint"] = json!({
        "id":"sv90-point", "term":"手間取る",
        "meaning":"Took longer than expected", "forms":["手間取る","手間取った"]
    });
    store
        .watch_review_save(&owner, serde_json::from_value(point).unwrap())
        .await
        .unwrap();
    let app = app_with_store(store.clone(), None);
    let ok = StatusCode::OK;
    let (status, rows) = req(&app, &user, "GET", &path, Value::Null).await;
    assert_eq!(status, ok);
    assert_eq!(rows["items"], json!([]));
    // The extension reuses the admitted target at the exact source cue.
    assert_eq!(select(&app, &user, 2000, "ja").await, id);
    apply(&app, &user, &id, "already_known", Uuid::new_v4(), ok).await;
    drop(app);
    let app = app_with_store(store, None);
    for hidden in [
        ROOT,
        "/v2/watch-review?saved=true",
        "/v2/watch-review?saved=true&known=true",
    ] {
        let (status, rows) = req(&app, &user, "GET", hidden, Value::Null).await;
        assert_eq!(status, ok);
        assert_eq!(rows["items"], json!([]));
    }
    let (status, rows) = req(&app, &user, "GET", &path, Value::Null).await;
    assert_eq!(status, ok);
    assert_eq!(rows["items"].as_array().unwrap().len(), 1);
    assert_eq!(rows["items"][0]["id"], id);
    assert_eq!(rows["items"][0]["feedback"], "already_known");
    let (_, rows) = req(&app, &other, "GET", &path, Value::Null).await;
    assert_eq!(rows["items"], json!([]));
    let receipt = Uuid::new_v4();
    for _ in 0..2 {
        let row = apply(&app, &user, &id, "undo_known", receipt, ok).await;
        assert_eq!(row["state"], "scheduled");
        assert_eq!(row["admittedAtMs"], 1);
        assert_eq!(row["bookmarked"], false);
        assert!(row["feedback"].is_null());
    }
    let (_, rows) = req(&app, &user, "GET", &path, Value::Null).await;
    assert_eq!(rows["items"], json!([]));
    let (_, rows) = req(&app, &user, "GET", ROOT, Value::Null).await;
    assert_eq!(rows["items"][0]["id"], id);
}

#[tokio::test]
async fn undo_known_after_reopening_without_a_bookmark() {
    use savi_cloud::store::InMemoryStore;
    reopened_known(std::sync::Arc::new(InMemoryStore::default())).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_retries_and_known_subtitles_match_memory() {
    use super::fixtures::app_with_store;
    use super::postgres_state::migrated_test_store;
    let Some((_, store)) = migrated_test_store().await else {
        return;
    };
    let store = std::sync::Arc::new(store);
    reopened_known(store.clone()).await;
    let app = app_with_store(store, None);
    offline_grades(&app).await;
    interrupted(&app).await;
    known_at_another_cue(&app).await;
    known_after_admission(&app).await;
}
