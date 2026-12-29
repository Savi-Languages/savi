use super::fixtures::{app, book, call, ID};
use super::*;

#[tokio::test]
async fn reading_roundtrip_idempotency_isolation_and_optimistic_progress() {
    let app = app();
    let path = format!("/v2/reading/{ID}");
    assert_eq!(
        call(&app, "", "GET", "/v2/reading", Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, saved) = call(&app, "a", "POST", "/v2/reading", book()).await;
    assert_eq!(status, StatusCode::CREATED, "{saved}");
    assert_eq!(saved["version"], 1);
    assert_eq!(
        call(&app, "a", "POST", "/v2/reading", book()).await.0,
        StatusCode::OK
    );
    let mut changed = book();
    changed["title"] = json!("different");
    assert_eq!(
        call(&app, "a", "POST", "/v2/reading", changed).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(&app, "b", "GET", &path, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        call(&app, "b", "GET", "/v2/reading", Value::Null).await.1["books"],
        json!([])
    );
    let state = json!({"expectedVersion":1,
        "progress":{"sentence":0,
        "audioMs":800,
        "finished":false,
        "archived":false,
        "bookmarks":[0],
    "audioFileId":null}});
    let (status, updated) = call(&app, "a", "PUT", &path, state.clone()).await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    assert_eq!(updated["version"], 2);
    assert_eq!(
        call(&app, "a", "PUT", &path, state).await.0,
        StatusCode::CONFLICT
    );
    let (_, got) = call(&app, "a", "GET", &path, Value::Null).await;
    assert_eq!(got["progress"]["audioMs"], 800);
    assert_eq!(
        got["document"]["sentences"][0]["words"][0]["reading"],
        "ねこ"
    );
    let list = call(&app, "a", "GET", "/v2/reading", Value::Null).await.1;
    assert!(list["books"][0].get("sentences").is_none());
    assert!(list["books"][0].get("document").is_none());
}

#[tokio::test]
async fn partial_saves_preserve_bookmarks_audio_and_reading_state() {
    let app = app();
    let mut doc = book();
    doc["sentences"]
        .as_array_mut()
        .unwrap()
        .push(json!({"text":"次の文。"}));
    let route = format!("/v2/reading/{ID}");
    let user = "resume";
    assert_eq!(
        call(&app, user, "POST", "/v2/reading", doc).await.0,
        StatusCode::CREATED
    );
    let initial = json!({"sentence":1,"audioMs":800,"bookmarks":[1],
        "audioFileId":"drive_file","finished":true,"archived":true,
        "startedAtMs":10,"lastReadAtMs":20});
    fn update(version: i64, progress: Value) -> Value {
        json!({"expectedVersion":version,"progress":progress})
    }
    let (status, _) =
        call(&app, user, "PUT", &route, update(1, initial.clone())).await;
    assert_eq!(status, StatusCode::OK);
    let (status, saved) = call(
        &app,
        user,
        "PUT",
        &route,
        update(2, json!({"audioMs":900,"lastReadAtMs":null})),
    )
    .await;
    let mut expected = initial;
    expected["audioMs"] = json!(900);
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["progress"], expected);
    let clear = json!({"bookmarks":[],"audioFileId":null,
        "archived":false,"finished":false,"sentence":0,"audioMs":0});
    let (status, saved) =
        call(&app, user, "PUT", &route, update(3, clear.clone())).await;
    assert_eq!(status, StatusCode::OK);
    for (key, value) in clear.as_object().unwrap() {
        assert_eq!(&saved["progress"][key], value);
    }
    assert_eq!(saved["progress"]["startedAtMs"], 10);
    assert_eq!(saved["progress"]["lastReadAtMs"], 20);
}

#[tokio::test]
async fn invalid_updates_leave_the_record_and_its_version_intact() {
    let app = app();
    let user = "invalid-progress";
    let path = format!("/v2/reading/{ID}");
    let (_, initial) = call(&app, user, "POST", "/v2/reading", book()).await;
    for change in [
        json!({}),
        json!({"misspelledBookmarks":[]}),
        json!({"sentence":null}),
        json!({"archived":"no"}),
        json!({"bookmarks":[1]}),
        json!({"audioMs":-1}),
    ] {
        let (status, _) = call(
            &app,
            user,
            "PUT",
            &path,
            json!({"expectedVersion":1,"progress":change}),
        )
        .await;
        assert!(status.is_client_error(), "{change}: {status}");
        let (_, after) = call(&app, user, "GET", &path, Value::Null).await;
        assert_eq!(after, initial);
    }
}

#[tokio::test]
async fn compact_progress_preserves_full_reads_and_partial_edits() {
    let app = app();
    let original = format!("/v2/reading/{ID}");
    let path = format!("{original}?compact=true");
    let mut doc = book();
    doc["sentences"] = json!(vec![json!({"text":"猫".repeat(1500)}); 500]);
    let (status, _) = call(&app, "a", "POST", "/v2/reading", doc).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = call(&app, "b", "GET", &path, Value::Null).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let update = json!({"expectedVersion":1,
        "progress":{"sentence":1, "bookmarks":[0], "audioMs":800}});
    let (status, data) = call(&app, "a", "PUT", &path, update.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        data.get("document").is_none(),
        "Progress returned the document"
    );
    assert!(data.to_string().len() < 512);
    assert_eq!(data["version"], 2);
    let (_, read) = call(&app, "a", "GET", &path, Value::Null).await;
    assert_eq!(read, data);
    let (status, _) = call(&app, "a", "PUT", &path, update).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let partial = json!({"expectedVersion":2,"progress":{"audioMs":4000}});
    let (_, saved) = call(&app, "a", "PUT", &path, partial).await;
    assert_eq!(saved["version"], 3);
    assert_eq!(saved["progress"]["bookmarks"], json!([0]));
    let (_, full) = call(&app, "a", "GET", &original, Value::Null).await;
    assert_eq!(full["document"]["sentences"].as_array().unwrap().len(), 500);
    assert_eq!(full["progress"], saved["progress"]);
}
