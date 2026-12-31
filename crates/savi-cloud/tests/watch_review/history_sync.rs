use super::fixtures::{app_with_store, item, req};
use super::*;
use serde_json::json;

async fn sync(a: axum::Router, b: axum::Router) {
    use savi_core::encounter::TokenEncounter;
    let user = format!("Bearer dev:timeline-{}", uuid::Uuid::new_v4());
    let path = "/v2/words/ja/history";
    let query = json!({"term":"手間取る"});
    let (status, original) =
        req(&a, &user, "POST", "/v2/watch-review", item()).await;
    assert_eq!(status, StatusCode::OK);
    let target =
        format!("/v2/watch-review/{}", original["id"].as_str().unwrap());
    let mut paired =
        TokenEncounter::new("ja", "手間取る", Some("review:episode".into()));
    paired.occurred_at_ms = 10;
    let grade = json!({"actionId":paired.id,"rating":"good",
        "history":{"direction":"reading","at":10}});
    let batch = json!({"encounters":[paired]});
    for device in [&a, &b] {
        assert_eq!(
            req(device, &user, "POST", "/v2/events", batch.clone())
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            req(device, &user, "PUT", &target, grade.clone()).await.0,
            StatusCode::OK
        );
    }
    let (_, audio) =
        req(&a, &user, "PUT", &target, json!({"rating":"listening"})).await;
    let listen = format!("/v2/watch-review/{}", audio["id"].as_str().unwrap());
    let heard = json!({"rating":"episode_again",
        "actionId":uuid::Uuid::new_v4(),
        "history":{"direction":"listening","at":20}});
    for _ in 0..2 {
        assert_eq!(
            req(&b, &user, "PUT", &listen, heard.clone()).await.0,
            StatusCode::OK
        );
    }
    // A legacy grade and a channel that doesn't fit the target must
    // never manufacture evidence that the learner heard this line.
    for payload in [
        json!({"rating":"easy"}),
        json!({"rating":"hard","history":{"direction":"listening","at":25}}),
    ] {
        assert_eq!(
            req(&a, &user, "PUT", &target, payload).await.0,
            StatusCode::OK
        );
    }
    let (_, result) = req(&b, &user, "POST", path, query.clone()).await;
    let events = result["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["kind"], "check");
    assert_eq!(events[0]["itemId"], audio["id"]);
    assert_eq!(events[0]["direction"], "listening");
    assert_eq!(events[0]["rating"], 1);
    assert_eq!(events[1]["direction"], "reading");
    assert_eq!(events[1]["rating"], 3);
    assert_eq!(result["firstAt"], 10);
    assert!(!result.to_string().contains("準備"));
    assert_eq!(
        req(&b, "Bearer dev:another", "POST", path, query.clone())
            .await
            .1["events"],
        json!([])
    );
    let (_, cleared) = req(
        &a,
        &user,
        "POST",
        "/v2/words/ja/history/clear",
        json!({"term":"手間取る","through":result["asOf"]}),
    )
    .await;
    assert!(cleared["clearedThrough"].is_number());
    // A previously unsent check and a replay of the original grade both
    // arrive on device B after the learner cleared the timeline on A.
    for payload in [
        grade,
        json!({"rating":"good","history":{"at":30,"direction":"production"}}),
    ] {
        assert_eq!(
            req(&b, &user, "PUT", &target, payload).await.0,
            StatusCode::OK
        );
    }
    let (_, empty) = req(&b, &user, "POST", path, query).await;
    assert_eq!(empty["events"], json!([]));
    assert_eq!(empty["clearedThrough"], cleared["clearedThrough"]);
}

#[tokio::test]
async fn line_checks_follow_the_account_across_clients() {
    let store = Arc::new(InMemoryStore::default());
    sync(
        app_with_store(store.clone(), None),
        app_with_store(store, None),
    )
    .await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn line_checks_follow_the_account_across_postgres_connections() {
    let Some((url, first)) = super::postgres_state::migrated_test_store().await
    else {
        return;
    };
    let second = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    sync(
        app_with_store(Arc::new(first), None),
        app_with_store(Arc::new(second), None),
    )
    .await;
}
