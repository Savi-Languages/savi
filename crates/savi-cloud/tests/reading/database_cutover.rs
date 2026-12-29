#[cfg(feature = "postgres")]
use super::fixtures::{app_with_store, call};
use super::*;

#[cfg(feature = "postgres")]
#[tokio::test]
#[ignore = "requires isolated SAVI_CACHE_TEST_DATABASE_URL"]
async fn postgres_cutover_and_explicit_refresh_across_independent_pools() {
    use savi_cloud::store::{PgStore, Store};
    let url = std::env::var("SAVI_CACHE_TEST_DATABASE_URL")
        .expect("isolated test database required");
    let parsed = url::Url::parse(&url).unwrap();
    assert!(matches!(parsed.scheme(), "postgres" | "postgresql"));
    assert_eq!(parsed.host_str(), Some("127.0.0.1"));
    assert!(
        parsed.port().is_some()
            && parsed.query().is_none()
            && parsed.fragment().is_none()
    );
    assert!(
        matches!(parsed.path(), "/savi_cache_qa" | "/savi_heard_qa"),
        "Refuse shared/production database"
    );
    let first = Arc::new(PgStore::connect_for_tests(&url).await.unwrap());
    first.migrate().await.unwrap();
    let second = Arc::new(PgStore::connect_for_tests(&url).await.unwrap());
    let user = format!("cache-test-{}", uuid::Uuid::new_v4());
    let reader = app_with_store(first.clone());
    let writer = app_with_store(second);
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    first
        .watch_context_put(&user, "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let (_, before) = call(
        &reader,
        &user,
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "terms":[{"lemma":"猫","surface":"猫","reportable":true},
    {"lemma":"食べる","surface":"食べる","reportable":true}]}),
    )
    .await;
    assert_eq!(before["labels"][0]["status"], "known");
    assert_eq!(
        call(
            &writer,
            &user,
            "PUT",
            "/v2/watch-review/baseline",
            json!({"records":[{"id":"eat",
        "forms":["食べる"],
        "meaning":"eat",
        "source":"confirmed",
        "points":[]}]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let request = json!({
        "lang":"ja",
        "termsKey":before["termsKey"],
        "previous":before["revision"]
    });
    let (_, after) = call(
        &reader,
        &user,
        "POST",
        "/v2/study/coverage",
        request.clone(),
    )
    .await;
    assert_eq!(after["labels"][0]["status"], "no_evidence", "{after}");
    assert_eq!(after["labels"][1]["status"], "known", "{after}");
    let action =
        savi_core::encounter::LearningAction::flagged("ja", "食べる", None);
    assert_eq!(
        call(
            &writer,
            &user,
            "POST",
            "/v2/events",
            json!({"actions":[action]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let mut fresh = request;
    fresh["previous"] = after["revision"].clone();
    fresh["fresh"] = json!(true);
    let (_, corrected) =
        call(&reader, &user, "POST", "/v2/study/coverage", fresh).await;
    assert_eq!(corrected["labels"][1]["bucket"], "word_box", "{corrected}");
}
