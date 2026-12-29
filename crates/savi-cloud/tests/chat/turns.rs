use super::fixtures::{app, req, scene, send, turn};
use super::*;

#[tokio::test]
async fn turns_are_appended_as_their_own_objects_and_read_back_in_order() {
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;

    for (seq, line) in [(0, "uno"), (1, "dos"), (2, "tres")] {
        let (status, body) = send(
            &app,
            req(
                "POST",
                "/v2/chat/sessions/s1/turns",
                "leon",
                Some(turn(seq, line)),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "turn {seq}: {body}");
    }

    // One object per turn, plus the head — not one growing object.
    assert_eq!(
        objects.keys(),
        vec![
            "chat/leon/s1/head.json",
            "chat/leon/s1/t0.json",
            "chat/leon/s1/t1.json",
            "chat/leon/s1/t2.json"
        ]
    );

    let (status, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    // The head is still the head; the parts arrive in order, unmerged — this
    // service does not read inside a transcript.
    assert_eq!(detail["transcript"]["beats"][0]["say"], "¿Su pasaporte?");
    let parts = detail["parts"].as_array().unwrap();
    assert_eq!(parts.len(), 3);
    assert_eq!(parts[0]["lines"][0]["say"], "uno");
    assert_eq!(parts[2]["lines"][0]["say"], "tres");
    assert_eq!(detail["turnCount"], 3, "the row tracks the latest turn");
}

#[tokio::test]
async fn re_posting_a_turn_replaces_it_rather_than_duplicating_it() {
    // A retried save must not double the conversation — the same idempotence
    // the event log has, keyed on the turn index.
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
            Some(turn(0, "first try")),
        ),
    )
    .await;
    send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "leon",
            Some(turn(0, "corrected")),
        ),
    )
    .await;

    assert_eq!(objects.keys().len(), 2, "head + one turn");
    let (_, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(detail["parts"].as_array().unwrap().len(), 1);
    assert_eq!(detail["parts"][0]["lines"][0]["say"], "corrected");
}

#[tokio::test]
async fn re_planning_a_scene_does_not_strand_the_turns_already_appended() {
    // "Keep going" rewrites the head. If that reset part_count, every turn
    // already stored would become unreadable AND undeletable — nothing else
    // knows how many there are.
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

    let (status, _) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(
        detail["parts"].as_array().unwrap().len(),
        2,
        "the turns must survive a re-plan"
    );

    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert!(objects.keys().is_empty(), "delete must reach every part");
}

#[tokio::test]
async fn a_missing_turn_is_null_in_place_rather_than_dropped() {
    // Dropping it would shift every later turn up and silently rewrite the
    // conversation. Null keeps the shape honest.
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
    objects.delete("chat/leon/s1/t0.json").unwrap();

    let (_, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    let parts = detail["parts"].as_array().unwrap();
    assert_eq!(parts.len(), 2);
    assert!(parts[0].is_null());
    assert_eq!(parts[1]["lines"][0]["say"], "dos");
}

#[tokio::test]
async fn a_turn_for_an_unknown_scene_is_404() {
    // A turn with no head is a transcript with no beginning; creating one
    // implicitly would hide a client that never saved the scene.
    let (app, _) = app();
    let (status, _) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/nope/turns",
            "leon",
            Some(turn(0, "uno")),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn one_user_cannot_append_to_anothers_scene() {
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    let before = objects.keys();
    let (status, _) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "khalifa",
            Some(turn(0, "uno")),
        ),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "another user's scene does not exist to them"
    );
    assert_eq!(objects.keys(), before, "and nothing was written");
}

#[tokio::test]
async fn an_absurd_turn_index_is_refused() {
    // part_count is the only record of how many objects exist, so an
    // unbounded seq would write objects nothing could ever delete.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    let (status, _) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "leon",
            Some(turn(9_999, "x")),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "leon",
            Some(turn(-1, "x")),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(objects.keys().len(), 1, "head only");
}

// ── Keys are derived, never read from the row ──────────────────────────────
