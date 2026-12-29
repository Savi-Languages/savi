use super::*;

#[cfg(feature = "postgres")]
#[test]
#[should_panic(expected = "Use a plain fixture URL")]
fn fixture_rejects_database_overrides_before_connecting() {
    review_database::fixture_url(
        "postgres://127.0.0.1/savi_feature_test?dbname=other",
    );
}

#[cfg(feature = "postgres")]
pub(super) async fn migrated_test_store(
) -> Option<(String, savi_cloud::store::PgStore)> {
    let url = match review_database::isolated_database_url().await {
        Ok(fresh) => fresh,
        Err(std::env::VarError::NotPresent) => {
            let url = std::env::var("SAVI_TEST_DATABASE_URL").ok()?;
            let parsed = review_database::fixture_url(&url);
            assert_eq!(parsed.path(), "/savi_feature_test");
            url
        }
        Err(_) => panic!("Invalid Review fixture configuration"),
    };
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    Some((url, store))
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn local_postgres_preserves_review_state_across_connections() {
    use savi_cloud::store::{PgStore, Store};
    let Some((url, store)) = migrated_test_store().await else {
        return;
    };
    let user = format!("watch-review-test-{}", uuid::Uuid::new_v4());
    let value = savi_cloud::watch_review::WatchItem {
        bookmarked: None,
        text_timing: "timed".into(),
        learning_point: None,
        id: "test-line".into(),
        lang: "ja".into(),
        episode_id: "test:1".into(),
        show: "Test".into(),
        episode_title: "Test".into(),
        line_start_ms: 1000,
        line_end_ms: 2000,
        line_text: "テスト".into(),
        focus: "テスト".into(),
        meaning: "test".into(),
        reason: "test fixture".into(),
        kind: "learn".into(),
        created_at_ms: 1,
        due_at_ms: 1,
        dismissed: false,
        state: "scheduled".into(),
        context: vec![],
        learning_kind: "vocabulary".into(),
        schedule: None,
        admitted_at_ms: None,
        feedback: None,
    };
    store.watch_review_save(&user, value.clone()).await.unwrap();
    store
        .watch_review_action(
            &user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: value.id.clone(),
                action: "dismiss".into(),
                at_ms: 10000,
            },
            3,
        )
        .await
        .unwrap()
        .unwrap();
    let duplicate =
        store.watch_review_save(&user, value.clone()).await.unwrap();
    assert!(duplicate.dismissed);
    assert_eq!(duplicate.due_at_ms, 1);
    assert!(store
        .watch_review_action(
            "other-user",
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: value.id.clone(),
                action: "restore".into(),
                at_ms: 10000
            },
            3
        )
        .await
        .unwrap()
        .is_none());
    store
        .watch_context_put(&user, "decision:test", r#"{"status":"pending"}"#)
        .await
        .unwrap();
    assert_eq!(store.watch_context_recent(&user).await.unwrap().len(), 1);
    assert!(store
        .watch_context_recent("other-user")
        .await
        .unwrap()
        .is_empty());
    drop(store);
    let fresh = PgStore::connect_for_tests(&url).await.unwrap();
    assert_eq!(
        fresh
            .watch_context_get(&user, "decision:test")
            .await
            .unwrap()
            .as_deref(),
        Some(r#"{"status":"pending"}"#)
    );
    let rows = fresh.watch_review_list(&user).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].dismissed);
    assert_eq!(rows[0].due_at_ms, 1);

    let mut point = value;
    point.id = "prepared".into();
    point.focus = " ".into();
    let meaning = format!("a\0\u{1}{}", "本".repeat(130));
    point.learning_point = Some(savi_cloud::review_pipeline::Point {
        id: "test-point".into(),
        term: "本".into(),
        meaning: meaning.clone(),
        forms: vec!["本".into()],
    });
    fresh.watch_review_save(&user, point).await.unwrap();
    fresh
        .watch_review_action(
            &user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: "prepared".into(),
                action: "already_known".into(),
                at_ms: 20000,
            },
            3,
        )
        .await
        .unwrap()
        .unwrap();
    let profile = fresh.review_profile(&user).await.unwrap();
    assert_eq!(profile["recordCount"], 1);
    assert_eq!(profile["sample"][0]["forms"][0], "本");
    assert_eq!(
        profile["sample"][0]["meaning"],
        meaning.chars().take(128).collect::<String>()
    );
}

#[cfg(feature = "postgres")]
pub(super) fn is_watch_review_ci_database(url: &str, port: &str) -> bool {
    let Ok(port) = port.parse::<u16>() else {
        return false;
    };
    port != 0
        && url == format!("postgres://postgres:test@127.0.0.1:{port}/postgres")
}

#[cfg(feature = "postgres")]
#[test]
fn watch_review_ci_database_requires_the_configured_local_endpoint() {
    let url = "postgres://postgres:test@127.0.0.1:49152/postgres";
    assert!(is_watch_review_ci_database(url, "49152"));
    assert!(!is_watch_review_ci_database(
        "postgres://postgres:test@127.0.0.1:0/postgres",
        "0",
    ));
    for port in ["", "49153", "65536", "unexpected"] {
        assert!(!is_watch_review_ci_database(url, port), "{port:?}");
    }
    for invalid in [
        "http://postgres:test@127.0.0.1:49152/postgres",
        "postgres://postgres:test@127.0.0.1/postgres",
        "postgres://postgres:test@127.0.0.1:49152",
        "postgres://postgres@127.0.0.1:49152/postgres",
        "postgres://postgres:other@127.0.0.1:49152/postgres",
        "postgres://other:test@127.0.0.1:49152/postgres",
        "postgres://postgres:test@localhost:49152/postgres",
        "postgres://postgres:test@example.org:49152/postgres",
        "postgres://postgres:test@127.0.0.1:49152/other",
        "postgres://postgres:test@127.0.0.1:49152/postgres?sslmode=disable",
        "postgres://postgres:test@127.0.0.1:49152/postgres#test",
    ] {
        assert!(!is_watch_review_ci_database(invalid, "49152"), "{invalid}");
    }
}
