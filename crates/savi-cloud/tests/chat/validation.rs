use super::fixtures::{app, app_with, req, scene, send};
use super::*;

#[tokio::test]
async fn an_oversized_transcript_is_413() {
    let (app, objects) = app();
    let mut big = scene("s1");
    let blob = "x".repeat(savi_cloud::chat::MAX_TRANSCRIPT_BYTES + 100);
    big["transcript"] = json!({ "blob": blob });
    let (status, _) =
        send(&app, req("POST", "/v2/chat/sessions", "leon", Some(big))).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(
        objects.keys().is_empty(),
        "nothing should have been written"
    );
}

#[tokio::test]
async fn a_deployment_without_object_storage_answers_501() {
    let app = app_with(None);
    let (status, _) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn scene_routes_require_auth() {
    let (app, _) = app();
    let res = app
        .oneshot(
            Request::builder()
                .uri("/v2/chat/sessions")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_transcript_is_stored_under_its_owner() {
    // Keys are namespaced by user, so a listing or a cleanup can never mix two
    // people's conversations.
    let (app, objects) = app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(objects.keys(), vec!["chat/leon/s1/head.json"]);
}

// ── Path traversal / tenant isolation ────────────────────────────────────────

#[tokio::test]
async fn a_scene_id_cannot_escape_its_owners_prefix() {
    // The id becomes part of the object path. Without validation, an id of
    // "../<victim>/scene" resolves out of the caller's prefix and OVERWRITES
    // somebody else's transcript — a cross-tenant write, not a malformed key.
    let (app, objects) = app();

    // Leon saves a scene normally.
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(objects.keys(), vec!["chat/leon/s1/head.json"]);

    // Khalifa tries to write into leon's prefix.
    let attack = scene("../leon/s1");
    let (status, body) = send(
        &app,
        req("POST", "/v2/chat/sessions", "khalifa", Some(attack)),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");

    // Nothing new was written, and leon's transcript is untouched.
    assert_eq!(objects.keys(), vec!["chat/leon/s1/head.json"]);
    let (_, detail) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(detail["transcript"]["beats"][0]["say"], "¿Su pasaporte?");
}

#[tokio::test]
async fn ids_outside_the_safe_character_set_are_rejected() {
    let (app, objects) = app();
    for bad in [
        "../evil",
        "a/b",
        "..",
        "with space",
        "sc%2fene",
        "",
        // Over the 64-character cap.
        "x".repeat(65).as_str(),
    ] {
        let (status, body) = send(
            &app,
            req("POST", "/v2/chat/sessions", "leon", Some(scene(bad))),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "accepted id {bad:?}: {body}"
        );
    }
    assert!(
        objects.keys().is_empty(),
        "nothing should have been written"
    );
}

#[tokio::test]
async fn ordinary_uuids_are_still_accepted() {
    // The validation must not be so strict it rejects what the client sends.
    let (app, _) = app();
    let (status, body) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions",
            "leon",
            Some(scene("9f2c1a84-3b7e-4d21-91cc-0a5e6f7b8c90")),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}
