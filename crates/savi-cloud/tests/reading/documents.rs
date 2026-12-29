#[cfg(feature = "postgres")]
use super::fixtures::app_with_store;
use super::fixtures::{app, book, call, ID};
use super::*;

#[tokio::test]
async fn a_multimegabyte_transcript_syncs_with_a_small_library_summary() {
    let app = app();
    let user = "long-transcript";
    let mut doc = book();
    let text = "字".repeat(5_000);
    doc["sentences"] = json!(vec![json!({"text":text}); 150]);
    assert!(doc.to_string().len() > 2 * 1024 * 1024);
    let (status, saved) =
        call(&app, user, "POST", "/v2/reading", doc.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(saved["document"], doc);
    let (_, list) = call(&app, user, "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["books"][0]["sentenceCount"], 150);
    assert_eq!(list["books"][0]["preview"], "字".repeat(240));
    assert!(list["books"][0].get("sentences").is_none());
    assert!(list["books"][0].get("document").is_none());
}

#[tokio::test]
async fn reading_rejects_invalid_documents_and_progress() {
    let app = app();
    for field in ["title", "lang"] {
        let mut b = book();
        b[field] = json!("");
        assert_eq!(
            call(&app, "a", "POST", "/v2/reading", b).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    for sentences in [
        json!([]),
        json!([{"text":"x","startMs":200,"endMs":100}]),
        json!([{"text":"x","startMs":0}]),
        json!([{
        "text":"x",
        "startMs":0,
        "endMs":100,
        "words":[{"text":"y","startMs":0,"endMs":200}]
        }]),
    ] {
        let mut b = book();
        b["sentences"] = sentences;
        assert_eq!(
            call(&app, "a", "POST", "/v2/reading", b).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    call(&app, "a", "POST", "/v2/reading", book()).await;
    assert_eq!(
        call(
            &app,
            "a",
            "PUT",
            &format!("/v2/reading/{ID}"),
            json!({"expectedVersion":1,"progress":{"sentence":999,"audioMs":0}})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn reading_preserves_and_validates_chapter_boundaries() {
    let app = app();
    let mut b = book();
    b["chapters"] = json!([{"title":"First","sentence":0}]);
    let (status, saved) =
        call(&app, "chapters", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(saved["document"]["chapters"], b["chapters"]);
    b["chapters"] = json!([{"title":"Outside","sentence":1}]);
    assert_eq!(
        call(&app, "bad", "POST", "/v2/reading", b).await.0,
        StatusCode::BAD_REQUEST
    );
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn concurrent_imports_return_one_stable_book_per_account() {
    use savi_cloud::store::PgStore;
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        return;
    };
    let first = PgStore::connect_for_tests(&url).await.unwrap();
    first.migrate().await.unwrap();
    let a = app_with_store(Arc::new(first));
    let b = app_with_store(Arc::new(
        PgStore::connect_for_tests(&url).await.unwrap(),
    ));
    let user = uuid::Uuid::new_v4().to_string();
    let second_user = uuid::Uuid::new_v4().to_string();
    let collection = "/v2/reading";
    let path = format!("{collection}/{ID}");
    let (left, right) = tokio::join!(
        call(&a, &user, "POST", collection, book()),
        call(&b, &user, "POST", collection, book()),
    );
    let mut status = [left.0.as_u16(), right.0.as_u16()];
    status.sort();
    assert_eq!(status, [200, 201]);
    assert_eq!(left.1, right.1);
    let mut other_book = book();
    other_book["title"] = json!("別の本");
    let (left, right) = tokio::join!(
        call(&a, &second_user, "POST", collection, book()),
        call(&b, &second_user, "POST", collection, other_book),
    );
    let mut status = [left.0.as_u16(), right.0.as_u16()];
    status.sort();
    assert_eq!(status, [201, 409]);
    let created = if left.0 == StatusCode::CREATED {
        left.1
    } else {
        right.1
    };
    let (_, got) = call(&a, &second_user, "GET", &path, Value::Null).await;
    assert_eq!(got, created);
    let (_, personal) = call(&b, &user, "GET", &path, Value::Null).await;
    assert_eq!(personal["document"], book());
    for account in [&user, &second_user] {
        let (_, list) = call(&a, account, "GET", collection, Value::Null).await;
        assert_eq!(list["books"].as_array().unwrap().len(), 1);
    }
}
