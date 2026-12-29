use super::fixtures::{app, item, req};
use super::*;

#[tokio::test]
async fn review_shelf_groups_sources_and_pages_only_ready_private_items() {
    check_shelf(app(), "test-shelf").await;
}

pub(super) async fn check_shelf(app: axum::Router, owner: &str) {
    use serde_json::json;
    let shelf = "/v2/watch-review/episodes";
    let path = "/v2/watch-review";
    let user: &str = &format!("Bearer dev:{owner}");
    let null = serde_json::Value::Null;
    assert_eq!(
        req(&app, "", "GET", &format!("{shelf}?lang=ja"), null.clone())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        req(&app, user, "HEAD", shelf, null.clone()).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        req(&app, "", "HEAD", shelf, null.clone()).await.0,
        StatusCode::UNAUTHORIZED
    );
    let preflight = app
        .clone()
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri(shelf)
                .header("origin", "https://savi-languages-prod.web.app")
                .header("access-control-request-method", "HEAD")
                .header("access-control-request-headers", "authorization")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        preflight.headers()["access-control-allow-origin"],
        "https://savi-languages-prod.web.app"
    );
    assert!(preflight.headers()["access-control-allow-methods"]
        .to_str()
        .unwrap()
        .split(',')
        .any(|m| m.trim() == "HEAD"));
    for index in 0..36 {
        let mut capture = item();
        capture["kind"] = json!("bookmark");
        capture["show"] = json!("Antihero");
        capture["focus"] = json!("");
        capture["episodeId"] = json!(format!("reading:book:{index}"));
        capture["episodeTitle"] = json!("Antihero S01E02");
        if index == 35 {
            capture["episodeId"] = json!("netflix:episode-2");
            capture["episodeTitle"] = json!("S01E02 Episode 2");
        }
        let (status, reply) = req(&app, user, "POST", path, capture).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }
    // A shared title alone does not identify a recording.
    for id in ["quiet-a", "quiet-b"] {
        let mut capture = item();
        capture["episodeId"] = json!(id);
        capture["episodeTitle"] = json!("Quiet evening");
        let (status, reply) = req(&app, user, "POST", path, capture).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }
    let get = |params: &[(&str, &str)]| {
        let qs = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(params.iter().copied())
            .finish();
        format!("{shelf}?lang=ja&{qs}")
    };
    let (_, other) =
        req(&app, "Bearer dev:b", "GET", &get(&[]), null.clone()).await;
    assert_eq!(other["episodes"], json!([]));
    let (_, wrong_language) =
        req(&app, user, "GET", &format!("{shelf}?lang=es"), null.clone()).await;
    assert_eq!(wrong_language["episodes"], json!([]));
    let (_, shows) = req(
        &app,
        user,
        "GET",
        &get(&[("shows", "true"), ("limit", "1")]),
        null.clone(),
    )
    .await;
    assert_eq!(shows["shows"], json!(["Antihero"]));
    assert_eq!(shows["episodes"], json!([]));
    assert_eq!(shows["items"], json!([]));
    let after_show = shows["next"].as_str().unwrap();
    let (_, more) = req(
        &app,
        user,
        "GET",
        &get(&[("shows", "true"), ("after", after_show)]),
        null.clone(),
    )
    .await;
    assert_eq!(more["shows"].as_array().unwrap().len(), 1);
    assert!(more["next"].is_null());
    assert_eq!(
        req(
            &app,
            user,
            "GET",
            &get(&[("after", after_show)]),
            null.clone()
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (_, matched) = req(
        &app,
        user,
        "GET",
        &get(&[("shows", "true"), ("q", "S01E02")]),
        null.clone(),
    )
    .await;
    assert_eq!(matched["shows"], json!(["Antihero"]));
    let (_, private_shows) = req(
        &app,
        "Bearer dev:b",
        "GET",
        &get(&[("shows", "true")]),
        null.clone(),
    )
    .await;
    assert_eq!(private_shows["shows"], json!([]));
    let (_, first) =
        req(&app, user, "GET", &get(&[("limit", "1")]), null.clone()).await;
    assert_eq!(first["episodes"].as_array().unwrap().len(), 1);
    let grouped = &first["episodes"][0];
    assert_eq!(grouped["title"], "Antihero S01E02");
    assert_eq!(grouped["ready"], 36);
    assert_eq!(grouped["saved"], 36);
    assert_eq!(first["items"], json!([]));
    assert!(grouped.get("lineText").is_none());
    let cursor = first["next"].as_str().unwrap();
    let (_, second) =
        req(&app, user, "GET", &get(&[("after", cursor)]), null.clone()).await;
    let rest = second["episodes"].as_array().unwrap();
    assert_eq!(rest.len(), 2);
    assert_ne!(rest[0]["key"], rest[1]["key"]);
    let key = grouped["key"].as_str().unwrap();
    let card_page =
        get(&[("episode", key), ("show", "Antihero"), ("limit", "900")]);
    let (_, batch) = req(&app, user, "GET", &card_page, null.clone()).await;
    let cards = batch["items"].as_array().unwrap();
    assert_eq!(cards.len(), 32);
    assert_eq!(batch["episodes"], json!([]));
    let selected = cards[7]["id"].as_str().unwrap();
    let set = json!([selected, "unrelated"]).to_string();
    let set_path =
        get(&[("episode", key), ("show", "Antihero"), ("ids", &set)]);
    let (status, refreshed) =
        req(&app, user, "GET", &set_path, null.clone()).await;
    assert_eq!(status, StatusCode::OK, "{refreshed}");
    assert_eq!(refreshed["items"].as_array().unwrap().len(), 1);
    assert_eq!(refreshed["items"][0]["id"], selected);
    let (_, private) =
        req(&app, "Bearer dev:b", "GET", &set_path, null.clone()).await;
    assert_eq!(private["items"], json!([]));
    for invalid in ["garbage".to_string(), json!(vec!["x"; 33]).to_string()] {
        let path =
            get(&[("episode", key), ("show", "Antihero"), ("ids", &invalid)]);
        assert_eq!(
            req(&app, user, "GET", &path, null.clone()).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    let next = batch["next"].as_str().unwrap();
    let (_, tail) = req(
        &app,
        user,
        "GET",
        &get(&[("episode", key), ("show", "Antihero"), ("after", next)]),
        null.clone(),
    )
    .await;
    let last = tail["items"].as_array().unwrap();
    assert_eq!(last.len(), 4);
    assert!(tail["next"].is_null());
    assert!(last
        .iter()
        .all(|i| !cards.iter().any(|c| c["id"] == i["id"])));
    check_untimed_shelf(&app, user).await;
    assert_eq!(
        req(&app, user, "GET", &get(&[("episode", key)]), null.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        req(&app, user, "GET", &get(&[("after", next)]), null)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

async fn check_untimed_shelf(app: &axum::Router, user: &str) {
    use serde_json::{json, Value::Null};
    let path = "/v2/watch-review";
    let shelf = "/v2/watch-review/episodes?lang=ja";
    let mut capture = item();
    capture["kind"] = json!("bookmark");
    capture["show"] = json!("Untimed");
    capture["episodeId"] = json!("spotify:track:1234567890123456789012");
    capture["episodeTitle"] = json!("Untimed S01E01");
    capture["textTiming"] = json!("untimed");
    capture["lineStartMs"] = json!(0);
    capture["lineEndMs"] = json!(0);
    let mut ids = std::collections::HashSet::new();
    for n in 0..3 {
        capture["lineText"] = json!(format!("手間取った。{n}"));
        let (status, row) = req(app, user, "POST", path, capture.clone()).await;
        assert_eq!(status, StatusCode::OK, "{row}");
        assert!(ids.insert(row["id"].as_str().unwrap().to_owned()));
    }
    let show = format!("{shelf}&show=Untimed");
    let (_, list) = req(app, user, "GET", &show, Null).await;
    let key = list["episodes"][0]["key"].as_str().unwrap();
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("episode", key);
    let page = format!("{show}&limit=2&{}", query.finish());
    let (_, first) = req(app, user, "GET", &page, Null).await;
    let cursor = first["next"].as_str().unwrap();
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("after", cursor);
    let next = format!("{page}&{}", query.finish());
    let (_, last) = req(app, user, "GET", &next, Null).await;
    assert!(last["next"].is_null());
    for batch in [first, last] {
        for card in batch["items"].as_array().unwrap() {
            assert_eq!(card["textTiming"], "untimed");
            assert!(ids.remove(card["id"].as_str().unwrap()));
        }
    }
    assert!(ids.is_empty());
    let (_, saved) = req(app, user, "POST", path, capture.clone()).await;
    let id = saved["id"].as_str().unwrap();
    let grade =
        json!({"rating":"episode_good","actionId":uuid::Uuid::new_v4()});
    let (_, rated) =
        req(app, user, "PUT", &format!("{path}/{id}"), grade).await;
    assert_eq!(rated["schedule"]["reviews"], 1);
    let (_, duplicate) = req(app, user, "POST", path, capture).await;
    let set = json!([id]).to_string();
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("ids", &set);
    let lookup = format!("{page}&{}", query.finish());
    let (_, batch) = req(app, user, "GET", &lookup, Null).await;
    assert_eq!(duplicate["id"], id);
    assert_eq!(duplicate["textTiming"], "untimed");
    assert_eq!(duplicate["schedule"], rated["schedule"]);
    assert_eq!(duplicate["dueAtMs"], rated["dueAtMs"]);
    // Grading moves the card off the ready-only shelf until it is due.
    assert_eq!(batch["items"], json!([]));
}
