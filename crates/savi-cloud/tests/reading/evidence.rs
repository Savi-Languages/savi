use super::fixtures::{app, app_with_store, book, call, ID};
use super::*;

#[tokio::test]
async fn a_short_excerpt_preserves_the_original_subtitle_cue_number() {
    let app = app();
    for (index, expected) in [
        (50_001_u64, StatusCode::CREATED),
        (9_007_199_254_740_991, StatusCode::CREATED),
        (9_007_199_254_740_992, StatusCode::BAD_REQUEST),
    ] {
        let mut doc = book();
        doc["sentences"][0]["sourceCue"] =
            json!({"index":index,"startMs":100,"endMs":300});
        let user = format!("excerpt-{index}");
        let (status, body) =
            call(&app, &user, "POST", "/v2/reading", doc).await;
        assert_eq!(status, expected, "{body}");
        if status.is_success() {
            let path = format!("/v2/reading/{ID}");
            let (_, got) = call(&app, &user, "GET", &path, Value::Null).await;
            assert_eq!(
                got["document"]["sentences"][0]["sourceCue"]["index"],
                index
            );
        }
    }
}

#[tokio::test]
async fn evidence_pages_and_previews_preserve_unicode_passages() {
    let app = app();
    let user = "unicode";
    let path = format!("/v2/reading/{ID}");
    let preview = "猫🌙".repeat(120);
    let text = format!("{preview}、雨です。");
    let mut doc = book();
    doc["sentences"] = json!([{"text":"序章。"},{"text":text}]);
    assert_eq!(
        call(&app, user, "POST", "/v2/reading", doc).await.0,
        StatusCode::CREATED
    );
    let (status, _) = call(
        &app,
        user,
        "PUT",
        &path,
        json!({"expectedVersion":1,"progress":{"sentence":1}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = call(&app, user, "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["books"][0]["preview"], preview);
    let page = format!("{path}/evidence?offset=1&count=1");
    let (status, result) = call(&app, user, "GET", &page, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let rows = result["sentences"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["index"], 1);
    let reconstructed: String = rows[0]["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .map(|token| token["text"].as_str().unwrap())
        .collect();
    assert_eq!(reconstructed, text);
    for count in [0, 51] {
        let page = format!("{path}/evidence?count={count}");
        assert_eq!(
            call(&app, user, "GET", &page, Value::Null).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    let page = format!("{path}/evidence?offset=2&count=50");
    let (status, result) = call(&app, user, "GET", &page, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["sentences"], json!([]));
}

#[tokio::test]
async fn reading_evidence_uses_existing_anki_and_never_creates_learning_events()
{
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let app = app_with_store(store.clone());
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    store
        .watch_context_put("evidence", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let mut b = book();
    b["sentences"][0]["text"] = json!(
        "猫が 歩く。
"
    );
    assert_eq!(
        call(&app, "evidence", "POST", "/v2/reading", b.clone())
            .await
            .0,
        StatusCode::CREATED
    );
    let (status, result) = call(
        &app,
        "evidence",
        "GET",
        &format!("/v2/reading/{ID}/evidence"),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let tokens = result["sentences"][0]["tokens"].as_array().unwrap();
    assert_eq!(
        tokens
            .iter()
            .map(|t| t["text"].as_str().unwrap())
            .collect::<String>(),
        b["sentences"][0]["text"].as_str().unwrap()
    );
    assert_eq!(
        tokens.iter().find(|t| t["text"] == "猫").unwrap()["status"],
        "known"
    );
    let particle = tokens.iter().find(|t| t["text"] == "が").unwrap();
    assert_eq!(particle["reportable"], false);
    assert!(particle["status"].is_null());
    assert_eq!(
        store.event_watermark("evidence", "ja").await.unwrap().0,
        None
    );
    assert_eq!(
        call(
            &app,
            "other",
            "GET",
            &format!("/v2/reading/{ID}/evidence"),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}
