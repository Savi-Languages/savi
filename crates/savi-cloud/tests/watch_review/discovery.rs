use super::fixtures::{app, app_with_ai, item, req};
use super::*;

#[test]
fn discovery_and_hover_admission_budgets_are_separate() {
    use savi_cloud::watch_review::{check_admission, WatchAction, WatchItem};
    let make = |id: usize, kind: &str| -> WatchItem {
        serde_json::from_value(serde_json::json!({
            "id":id.to_string(),
                "lang":"ja",
                "episodeId":"ep",
                "show":"show",
                "episodeTitle":"ep",
                "lineStartMs":0,
                "lineEndMs":1000,
            "lineText":"test",
                "focus":format!("word{id}"),
                "meaning":"test",
                "reason":"test",
                "kind":kind,
                "createdAtMs":0,
                "dueAtMs":0,
                "dismissed":false,
            "state":"candidate"
        }))
        .unwrap()
    };
    let mut items: Vec<_> = (0..20).map(|i| make(i, "hover")).collect();
    items.extend((20..31).map(|i| make(i, "discovery")));
    items.push(make(31, "hover"));
    let mut actions = vec![];
    for i in 0..30 {
        let a = WatchAction {
            id: uuid::Uuid::new_v4(),
            item_id: i.to_string(),
            action: "admit".into(),
            at_ms: 1000,
        };
        assert!(
            check_admission(&items, &actions, &a, 20).is_ok(),
            "admit {i}"
        );
        savi_cloud::watch_review::apply_action(&mut items[i], &a).unwrap();
        actions.push(a);
    }
    for (id, rating) in [(30, "admit"), (30, "episode_good"), (31, "admit")] {
        let a = WatchAction {
            id: uuid::Uuid::new_v4(),
            item_id: id.to_string(),
            action: rating.into(),
            at_ms: 1000,
        };
        assert!(
            check_admission(&items, &actions, &a, 20).is_err(),
            "cannot bypass exhausted {id}"
        );
    }
    let tomorrow = WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: "30".into(),
        action: "admit".into(),
        at_ms: 86401000,
    };
    // Existing due reviews must not consume today's new discovery allowance.
    assert!(check_admission(&items, &actions, &tomorrow, 20).is_ok());
}

#[tokio::test]
async fn discoveries_require_opt_in_and_validate_sources_before_saving() {
    use serde_json::json;
    let pick = |index: usize, focus: &str, lemma: &str| {
        json!({
            "lineIndex":index,
            "decision":"save",
            "category":"new_word",
            "focus":focus,
            "quote":if index==0 {"準備が必要です。"}else{"約束を守る。"},
            "meaning":"Useful contextual meaning",
            "reason":"Useful in everyday planning",
            "novelty":"",
            "confidence":0.95,
            "targetLemmas":[lemma]
        })
    };
    let completion = json!({"picks":[pick(0,"準備","準備"),
        pick(0,"必要","必要"),
        pick(1,"約束","約束"),
        pick(0,"猫","準備")],
        "summary":"One useful gap."})
    .to_string();
    let fake = Arc::new(
        savi_cloud::ai::FakeLlm::default()
            .with_chat("episode-discovery-openrouter", Ok(&completion)),
    );
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new(
            "openrouter",
            false,
            "openrouter/free",
        )],
        vec![],
        fake.clone(),
    )));
    const SUBS: &str = concat!(
        "1\n00:00:01,000 --> 00:00:02,000\n準備が必要です。\n\n",
        "2\n00:00:03,000 --> 00:00:04,000\n約束を守る。\n"
    );
    let body = json!({
        "lang": "ja",
        "episodeId": "test-discovery",
        "subtitles": SUBS,
        "watchedStartsMs": [1000],
    });
    assert_eq!(
        req(&a, "", "POST", "/v2/watch-review/discover", body.clone())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review/discover",
            body.clone()
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert!(fake.chat_calls().is_empty());
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviEpisodeDiscoveries",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/watch-review/knowledge",
        json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"必要",
        "method":"word",
        "intervalDays":60,
        "reviewed":true,
        "suspended":false}]}),
    )
    .await;
    let (status, result) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review/discover",
        body.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["added"], 1, "{result}");
    assert_eq!(result["picks"][0]["focus"], "準備");
    assert_eq!(result["fullTranscriptLines"], 2);
    assert_eq!(result["model"], fake.chat_specs()[0].2);
    let inputs = fake.chat_inputs();
    let payload: serde_json::Value =
        serde_json::from_str(&inputs[0][1].content).unwrap();
    assert_eq!(
        payload["transcript"].as_array().unwrap().len(),
        2,
        "Full episode is context, including the unwatched cue"
    );
    assert!(payload["candidates"].as_array().unwrap().iter().all(|c| c
        ["lineIndices"]
        .as_array()
        .unwrap()
        .iter()
        .all(|i| i == 0)));
    assert!(!payload["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["lemma"] == "必要"));
    assert!(payload["wordEvidence"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["lemma"] == "必要" && e["status"] == "known"));

    // Repeat and another device share one cached result, with no second model
    // call.
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review/discover",
            body
        )
        .await
        .1,
        result
    );
    assert_eq!(fake.chat_calls().len(), 1);
    let (_, items) =
        req(&a, "Bearer dev:a", "GET", "/v2/watch-review", json!(null)).await;
    assert_eq!(items["items"].as_array().unwrap().len(), 1);
    assert_eq!(items["items"][0]["kind"], "discovery");
    assert_eq!(items["items"][0]["state"], "scheduled");
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "GET",
            "/v2/watch-review/discover",
            json!(null)
        )
        .await
        .1["used"],
        1
    );
    assert_eq!(
        req(
            &a,
            "Bearer dev:b",
            "GET",
            "/v2/watch-review/discover",
            json!(null)
        )
        .await
        .1["used"],
        0
    );
}

#[tokio::test]
async fn discoveries_exclude_saved_targets_and_allow_zero_results() {
    use serde_json::json;
    let a = app();
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviEpisodeDiscoveries",
        json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    // An existing learning target excludes the same inflected lemma on another
    // cue.
    let mut saved = item();
    saved["focus"] = json!("準備");
    req(&a, "Bearer dev:a", "POST", "/v2/watch-review", saved).await;
    let body = json!({"lang":"ja",
        "episodeId":"test-zero",
        "subtitles":"1\n00:00:01,000 --> 00:00:02,000\n準備。\n",
        "watchedStartsMs":[1000]});
    let (status, r) = req(
        &a,
        "Bearer dev:a",
        "POST",
        "/v2/watch-review/discover",
        body,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["added"], 0);
}
