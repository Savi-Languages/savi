use super::fixtures::{app, app_with_store, item, req};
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
    assert_eq!(result["firstAt"], 0);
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

async fn saved_and_due(store: Arc<dyn savi_cloud::store::Store>) {
    use serde_json::{json, Value::Null};
    let owner = format!("stats-{}", uuid::Uuid::new_v4());
    let user = format!("Bearer dev:{owner}");
    let id = uuid::Uuid::new_v4().to_string();
    let mut row = item();
    row["id"] = json!(id);
    row["createdAtMs"] = json!(1);
    row["dueAtMs"] = json!(2);
    row["admittedAtMs"] = json!(1);
    row["dismissed"] = json!(false);
    row["bookmarked"] = json!(true);
    row["learningPoint"] = json!({
        "id":"stats-point", "term":"手間取る",
        "meaning":"Took longer than expected", "forms":["手間取る","手間取った"]
    });
    // A second cue keeps its own schedule but shares the learning point.
    // Known must suppress its due count even without feedback on that row.
    let mut second = row.clone();
    second["id"] = json!(uuid::Uuid::new_v4());
    second["lineStartMs"] = json!(6000);
    second["lineEndMs"] = json!(8000);
    second["bookmarked"] = json!(false);
    for entry in [row, second] {
        let item = serde_json::from_value(entry).unwrap();
        store.watch_review_save(&owner, item).await.unwrap();
    }
    let app = app_with_store(store, None);
    let edit = format!("/v2/watch-review/{id}");
    let path = "/v2/stats/personal?lang=ja&fromMs=0&toMs=86400000";
    let saved = "/v2/watch-review?saved=true";
    for (action, count, due) in [
        ("", 1, 2),
        ("already_known", 1, 0),
        ("undo_known", 1, 2),
        ("remove_bookmark", 0, 2),
    ] {
        if !action.is_empty() {
            let body = json!({"rating":action,"actionId":uuid::Uuid::new_v4()});
            let (status, data) = req(&app, &user, "PUT", &edit, body).await;
            assert_eq!(status, StatusCode::OK, "{data}");
        }
        let (_, list) = req(&app, &user, "GET", saved, Null).await;
        assert_eq!(list["items"].as_array().unwrap().len(), count);
        let (status, data) = req(&app, &user, "GET", path, Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(data["saved"], count, "{action}");
        assert_eq!(data["due"], due, "{action}");
        assert!(!data.to_string().contains("手間"));
    }

    // Saved uses case-insensitive language subtags, never raw prefixes.
    for tag in ["JA-JP", "jap", "es"] {
        let mut row = item();
        row["lang"] = json!(tag);
        row["bookmarked"] = json!(true);
        let (status, data) =
            req(&app, &user, "POST", "/v2/watch-review", row).await;
        assert_eq!(status, StatusCode::OK, "{data}");
    }
    let (_, data) = req(&app, &user, "GET", path, Null).await;
    assert_eq!(data["saved"], 1);
    assert_eq!(data["due"], 3);
    let other = format!("Bearer dev:stats-{}", uuid::Uuid::new_v4());
    let (_, data) = req(&app, &other, "GET", path, Null).await;
    assert_eq!(data["saved"], 0);
    assert_eq!(data["due"], 0);
}

#[tokio::test]
async fn personal_stats_preserve_known_and_regional_saves() {
    saved_and_due(Arc::new(InMemoryStore::default())).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_personal_stats_preserve_known_and_regional_saves() {
    let Some((_, store)) = super::postgres_state::migrated_test_store().await
    else {
        return;
    };
    saved_and_due(Arc::new(store)).await;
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

    let more: Vec<_> = (0..500)
        .map(|i| {
            let mut row = TokenEncounter::new("ja", "飲んだ", None);
            row.occurred_at_ms = rows[0].occurred_at_ms + 1 + i;
            row
        })
        .collect();
    for group in more.chunks(100) {
        assert_eq!(
            req(&a, user, "POST", "/v2/events", json!({"encounters":group}))
                .await
                .0,
            StatusCode::OK
        );
    }
    let (_, later) =
        req(&a, user, "POST", path, json!({"term":"食べる"})).await;
    assert_eq!(later["events"], body["events"]);
    assert_eq!(later["indexing"], false);
}

#[tokio::test]
async fn timeline_clear_is_scoped_and_blocks_late_offline_entries() {
    use savi_core::encounter::TokenEncounter;
    use savi_core::review::{Direction, ReviewEvent};
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:timeline";
    let other = "Bearer dev:peer";
    let path = "/v2/words/ja/history";
    let clear = "/v2/words/ja/history/clear";
    let call = |who: &'static str, url: &'static str, term: &'static str| {
        req(&a, who, "POST", url, json!({"term":term,"through":30}))
    };
    let row = |lang: &str, surface: &str, at: i64| {
        let mut e = TokenEncounter::new(lang, surface, None);
        e.occurred_at_ms = at;
        e
    };
    for who in [user, other] {
        let mut grade =
            ReviewEvent::new("ja", "声", "voice", Direction::Production, 3);
        grade.occurred_at_ms = 12;
        let batch = json!({"encounters":[row("ja","声",10),
            row("ja","空",10),row("en","声",10)],"reviews":[grade]});
        assert_eq!(
            req(&a, who, "POST", "/v2/events", batch).await.0,
            StatusCode::OK
        );
    }
    assert_eq!(call(user, clear, " ").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(
        call(user, path, "声").await.1["events"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let cutoff = call(user, clear, " 声 ").await.1["clearedThrough"]
        .as_i64()
        .unwrap();
    let (_, empty) = call(user, path, "声").await;
    assert_eq!(empty["events"], json!([]));
    assert_eq!(empty["clearedThrough"], cutoff);
    assert!(empty["firstAt"].is_null());
    for (owner, route, term, count) in [
        (other, path, "声", 2),
        (user, path, "空", 1),
        (user, "/v2/words/en/history", "声", 1),
    ] {
        let (_, response) = call(owner, route, term).await;
        assert!(response["clearedThrough"].is_null());
        assert_eq!(response["events"].as_array().unwrap().len(), count);
    }
    let batch =
        json!({"encounters":[row("ja","声",cutoff),row("ja","声",cutoff+1)]});
    for _ in 0..2 {
        assert_eq!(
            req(&a, user, "POST", "/v2/events", batch.clone()).await.0,
            StatusCode::OK
        );
    }
    assert_eq!(call(user, clear, "声").await.1["clearedThrough"], cutoff);
    let (_, again) = call(user, path, "声").await;
    assert_eq!(again["events"].as_array().unwrap().len(), 1);
    assert_eq!(again["firstAt"], cutoff + 1);
}

#[tokio::test]
async fn initial_index_progresses_across_distinct_batches() {
    use savi_core::encounter::TokenEncounter;
    use serde_json::json;
    let a = app();
    let user = "Bearer dev:imported";
    let mut events: Vec<_> = (0..501)
        .map(|n| TokenEncounter::new("ja", &format!("例{n}"), None))
        .collect();
    let hit = TokenEncounter::new("ja", "食べた", None);
    events.push(hit.clone());
    for rows in events.chunks(100) {
        assert_eq!(
            req(&a, user, "POST", "/v2/events", json!({"encounters":rows}))
                .await
                .0,
            StatusCode::OK
        );
    }
    let read = || {
        req(
            &a,
            user,
            "POST",
            "/v2/words/ja/history",
            json!({"term":"食べる"}),
        )
    };
    assert_eq!(read().await.1["indexing"], true);
    let (_, done) = read().await;
    assert_eq!(done["indexing"], false);
    assert_eq!(done["events"][0]["id"], hit.id);
}
