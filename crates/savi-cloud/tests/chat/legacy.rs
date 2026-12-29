use super::fixtures::{app, app_and_store, req, scene, send, turn};
use super::*;

#[tokio::test]
async fn a_scene_saved_before_the_split_opens_and_deletes_completely() {
    // Before the transcript was split, a scene lived in ONE object at
    // `chat/<user>/<id>.json`. Re-saved after the split it has a `head.json`
    // as well, and deleting only the key the row named left the other.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    let head = objects.get("chat/leon/s1/head.json").unwrap().unwrap();
    objects.delete("chat/leon/s1/head.json").unwrap();
    objects
        .put("chat/leon/s1.json", head, "application/json")
        .unwrap();

    let (status, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["transcript"]["beats"][0]["say"], "¿Su pasaporte?");

    // Re-saved: now both objects exist.
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(objects.keys().len(), 2);
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert!(objects.keys().is_empty(), "{:?}", objects.keys());
}

#[tokio::test]
async fn appending_to_a_deleted_scene_does_not_bring_it_back() {
    // Appending read the row, wrote the object, then upserted the row back —
    // so a DELETE between the two was undone. An append is now a conditional
    // update, and a tombstone refuses it.
    use savi_cloud::store::{ChatTurnUpdate, ChatWrite, Store};
    let (app, _objects, store) = app_and_store();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    let turn = ChatTurnUpdate {
        covered_lemmas: "maleta".into(),
        turn_count: 1,
        outcome: None,
        part_count: 1,
        ended_at_ms: None,
        updated_at_ms: 1,
    };
    assert_eq!(
        store.chat_session_append("leon", "s1", turn).await.unwrap(),
        ChatWrite::Deleted
    );
    let row = store.chat_session("leon", "s1").await.unwrap().unwrap();
    assert!(row.deleted_at_ms.is_some());
    assert_eq!(row.covered_lemmas, "", "the refused turn wrote no text");
}

// ── Deletion against concurrent writers ────────────────────────────────────
