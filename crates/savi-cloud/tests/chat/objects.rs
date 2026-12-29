use super::fixtures::{app, app_and_store, req, scene, send, turn};
use super::*;

#[tokio::test]
async fn deleting_a_scene_removes_the_transcript_not_just_the_row() {
    // The failure this guards against is silent: the scene vanishes from the
    // list while the conversation sits in a bucket forever.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(objects.keys().len(), 1);
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert!(objects.keys().is_empty());
}

#[tokio::test]
async fn one_users_delete_cannot_remove_anothers_transcript() {
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "khalifa", None)).await;
    assert_eq!(objects.keys().len(), 1, "leon's transcript must survive");
}

#[tokio::test]
async fn a_row_whose_object_vanished_still_opens() {
    // A row can outlive its object — a failed write, a manual cleanup. Saying
    // "this scene has no transcript" beats a 500 on the resume list.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    objects.delete("chat/leon/s1/head.json").unwrap();

    let (status, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["transcript"], serde_json::Value::Null);
    assert_eq!(detail["title"], "Check-in");
}

#[tokio::test]
async fn a_head_that_will_not_parse_is_a_500_rather_than_another_null() {
    // Absence and corruption used to arrive as the same `transcript: null`,
    // because the handler read the bytes and then did `.ok()` on the parse.
    // The client then had to describe its own ignorance: "the row exists but
    // its head object is missing or unusable". Absence is a real state of the
    // world and the client's business; a head we wrote and cannot read back is
    // ours, and it belongs in the logs with a 500 against it.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    objects
        .put(
            "chat/leon/s1/head.json",
            b"{not json".to_vec(),
            "application/json",
        )
        .unwrap();

    let (status, body) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body["code"], "scene_head_malformed");
}

#[tokio::test]
async fn one_corrupt_turn_does_not_cost_the_eleven_good_ones() {
    // The deliberate asymmetry with the head: a scene with no head cannot be
    // opened at all, so failing loudly there is free. A scene with one bad
    // turn is still worth reading, and a 500 would discard the rest of the
    // conversation in order to report it.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "leon",
            Some(turn(0, "uno")),
        ),
    )
    .await;
    send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "leon",
            Some(turn(1, "dos")),
        ),
    )
    .await;
    objects
        .put(
            "chat/leon/s1/t0.json",
            b"]]garbled".to_vec(),
            "application/json",
        )
        .unwrap();

    let (status, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    let parts = detail["parts"].as_array().unwrap();
    assert!(parts[0].is_null());
    assert_eq!(parts[1]["lines"][0]["say"], "dos");
}

#[tokio::test]
async fn a_rewritten_object_key_cannot_reach_another_users_scene() {
    // `object_key` is a column, so it is only as trustworthy as whoever can
    // write the table. Read from the row, pointing your own row at someone
    // else's head let you read it — and delete it.
    use savi_cloud::store::Store;
    let (app, objects, store) = app_and_store();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "bob", Some(scene("b1"))),
    )
    .await;
    send(
        &app,
        req("POST", "/v2/chat/sessions", "eve", Some(scene("e1"))),
    )
    .await;
    let mut row = store.chat_session("eve", "e1").await.unwrap().unwrap();
    row.object_key = "chat/bob/b1/head.json".into();
    store.chat_session_put("eve", row).await.unwrap();
    objects.delete("chat/eve/e1/head.json").unwrap();

    let (status, detail) =
        send(&app, req("GET", "/v2/chat/sessions/e1", "eve", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["transcript"], serde_json::Value::Null, "{detail}");

    send(&app, req("DELETE", "/v2/chat/sessions/e1", "eve", None)).await;
    assert!(
        objects.get("chat/bob/b1/head.json").unwrap().is_some(),
        "bob's scene must survive eve's delete"
    );
}
