use super::fixtures::{app, item, req};
use super::*;

#[tokio::test]
async fn word_history_is_scoped_bounded_and_omits_raw_sources() {
    use savi_core::encounter::TokenEncounter;
    use savi_core::review::{Direction, ReviewEvent};
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:alice";
    let rows: Vec<_> = (0..105)
        .map(|i| {
            let mut e = TokenEncounter::new(
                "ja",
                "声",
                Some("chat:spoken:private-id".into()),
            );
            e.occurred_at_ms = i;
            e
        })
        .collect();
    let rating =
        ReviewEvent::new("ja", "声", "voice", Direction::Production, 3);
    let batch = json!({"encounters":rows,"reviews":[rating]});
    assert_eq!(
        req(&a, user, "POST", "/v2/events", batch).await.0,
        StatusCode::OK
    );
    let path = "/v2/words/ja/history";
    let query = json!({"term":"声"});
    let (status, result) = req(&a, user, "POST", path, query.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let events = result["events"].as_array().unwrap();
    assert_eq!(events.len(), 101);
    assert_eq!(events[0]["kind"], "reply");
    assert_eq!(events[0]["at"], 104);
    assert_eq!(events[100]["rating"], 3);
    assert!(!result.to_string().contains("private-id"));
    for (account, route) in
        [("Bearer dev:bob", path), (user, "/v2/words/es/history")]
    {
        let (_, empty) = req(&a, account, "POST", route, query.clone()).await;
        assert_eq!(empty["events"], json!([]));
    }
}

#[tokio::test]
async fn episode_recall_is_private_immutable_and_listening_first() {
    use serde_json::json;
    let a = app();
    let path = format!("/v2/episode-recall/{}", "a".repeat(64));
    let base = json!({"slot":0,"anchor":10,"at":10,
        "samples":[{"cue":4,"reading":5500}]});
    let post = |user: &'static str, b| req(&a, user, "POST", &path, b);
    let mut forged = base.clone();
    forged["text"] = json!("transcript");
    assert!(!post("Bearer dev:a", forged).await.0.is_success());
    let (_, first) = post("Bearer dev:a", base.clone()).await;
    assert_eq!(first[0]["samples"][0]["reading"], 5500);
    let mut other = base.clone();
    other["samples"][0]["reading"] = json!(3100);
    assert_eq!(post("Bearer dev:a", other.clone()).await.1, first);
    assert_eq!(
        post("Bearer dev:b", other).await.1[0]["samples"][0]["reading"],
        3100
    );
    let answer =
        |slot, hit| json!({"slot":slot,"at":12,"anchor":10,"result":hit});
    assert_eq!(
        post("Bearer dev:a", answer(2, true)).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post("Bearer dev:a", answer(1, false)).await.1[1]["result"],
        false
    );
    assert_eq!(
        post("Bearer dev:a", answer(1, true)).await.1[1]["result"],
        false
    );
    // A second offline device heard it earlier and had already read it
    // when the first device won the listening slot.
    let mut earlier = answer(2, true);
    earlier["at"] = json!(11);
    let (_, both) = post("Bearer dev:a", earlier).await;
    assert_eq!(both[1]["at"], 12);
    assert_eq!(both[2]["at"], 11);
    assert_eq!(both[2]["result"], true);
    assert_eq!(
        post("Bearer dev:b", base).await.1.as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn personal_stats_separate_bookmarks_from_due_and_omit_content() {
    use serde_json::{json, Value::Null};
    let app = app();
    let user = "Bearer dev:stats";
    let mut i = item();
    i["bookmarked"] = false.into();
    let (_, first) = req(&app, user, "POST", "/v2/watch-review", i).await;
    let url = "/v2/stats/personal?lang=ja&fromMs=0&toMs=82800000";
    let (_, stats) = req(&app, user, "GET", url, Null).await;
    assert_eq!(stats["saved"], 0);
    assert_eq!(stats["due"], 1);
    assert_eq!(stats["measuredMs"], 0);
    let edit = format!("/v2/watch-review/{}", first["id"].as_str().unwrap());
    req(&app, user, "PUT", &edit, json!({"rating":"save_bookmark"})).await;
    let (_, mine) = req(&app, user, "GET", url, Null).await;
    assert_eq!(mine["saved"], 1);
    assert_eq!(mine["due"], 1);
    assert!(!mine.to_string().contains("手間"));
    let (_, other) = req(&app, "Bearer dev:other", "GET", url, Null).await;
    assert_eq!(other["saved"], 0);
    assert_eq!(other["due"], 0);
    let (_, es) = req(&app, user, "GET", &url.replace("ja", "es"), Null).await;
    assert_eq!(es["saved"], 0);
    assert_eq!(
        req(&app, user, "GET", &url.replace("82800000", "0"), Null)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn word_history_includes_verified_inflections() {
    use savi_core::encounter::TokenEncounter;
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:learner";
    let rows: Vec<_> = ["食べた", "飲んだ", "食器"]
        .iter()
        .map(|s| TokenEncounter::new("ja", *s, Some("reader:listen".into())))
        .collect();
    let batch = json!({"encounters":rows});
    assert_eq!(
        req(&a, user, "POST", "/v2/events", batch).await.0,
        StatusCode::OK
    );
    let path = "/v2/words/ja/history";
    let (_, body) = req(&a, user, "POST", path, json!({"term":"食べる"})).await;
    let events = body["events"].as_array().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], rows[0].id);
    assert_eq!(events[0]["kind"], "listening");
}
