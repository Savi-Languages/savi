use super::fixtures::{app_with_store, item, req};
use super::*;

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
