use super::fixtures::{app, req, scene, send};
use super::*;

#[tokio::test]
async fn save_list_get_delete_round_trip() {
    let (app, objects) = app();

    let (status, created) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["targetLemmas"], json!(["maleta", "facturar"]));
    assert_eq!(created["turnCount"], 4);

    // The listing is metadata only — no transcript rides along.
    let (status, listed) =
        send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
    assert!(listed["sessions"][0].get("transcript").is_none());

    let (status, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["transcript"]["beats"][0]["say"], "¿Su pasaporte?");
    assert_eq!(detail["title"], "Check-in");

    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(
        objects.keys().is_empty(),
        "the transcript must go with the row"
    );
}

#[tokio::test]
async fn saving_again_replaces_rather_than_duplicating() {
    // A scene is saved repeatedly as it is played.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;

    let mut later = scene("s1");
    later["turnCount"] = json!(9);
    later["outcome"] = json!("succeeded");
    later["transcript"] =
        json!({ "beats": [{ "speaker": "agent", "say": "Listo." }] });
    send(&app, req("POST", "/v2/chat/sessions", "leon", Some(later))).await;

    let (_, listed) =
        send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(listed["sessions"][0]["turnCount"], 9);
    assert_eq!(listed["sessions"][0]["outcome"], "succeeded");
    assert_eq!(objects.keys().len(), 1, "one scene, one object");

    let (_, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(detail["transcript"]["beats"][0]["say"], "Listo.");
}

#[tokio::test]
async fn another_users_scene_is_404_not_403() {
    // 403 would confirm the scene exists.
    let (app, _) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;

    let (status, _) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "khalifa", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/s1", "khalifa", None))
            .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (_, listed) =
        send(&app, req("GET", "/v2/chat/sessions", "khalifa", None)).await;
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn scenes_list_newest_first_and_filter_by_language() {
    let (app, _) = app();
    let mut old = scene("old");
    old["startedAtMs"] = json!(1000);
    let mut recent = scene("recent");
    recent["startedAtMs"] = json!(9000);
    let mut other = scene("ja");
    other["lang"] = json!("ja");
    other["startedAtMs"] = json!(5000);

    for s in [old, recent, other] {
        send(&app, req("POST", "/v2/chat/sessions", "leon", Some(s))).await;
    }

    let (_, all) =
        send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    let ids: Vec<&str> = all["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["recent", "ja", "old"]);

    let (_, es) =
        send(&app, req("GET", "/v2/chat/sessions?lang=es", "leon", None)).await;
    assert_eq!(es["sessions"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn two_users_may_hold_the_same_scene_id() {
    // Ids are client-generated, so a globally-unique key would let one account
    // squat another's: the colliding save becomes a silent no-op that still
    // answers 200, leaving the writer with a scene they cannot reopen.
    let (app, objects) = app();

    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("shared"))),
    )
    .await;

    let mut theirs = scene("shared");
    theirs["title"] = json!("Khalifa's scene");
    theirs["transcript"] =
        json!({ "beats": [{ "speaker": "agent", "say": "こんにちは" }] });
    let (status, _) = send(
        &app,
        req("POST", "/v2/chat/sessions", "khalifa", Some(theirs)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Both exist, in their own prefixes, with their own contents.
    assert_eq!(
        objects.keys(),
        vec![
            "chat/khalifa/shared/head.json",
            "chat/leon/shared/head.json"
        ]
    );
    let (_, mine) =
        send(&app, req("GET", "/v2/chat/sessions/shared", "leon", None)).await;
    assert_eq!(mine["title"], "Check-in");
    let (_, theirs) = send(
        &app,
        req("GET", "/v2/chat/sessions/shared", "khalifa", None),
    )
    .await;
    assert_eq!(theirs["title"], "Khalifa's scene");
}

// ── SV-10: the transcript is appended a turn at a time ───────────────────────
