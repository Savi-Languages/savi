//! `/v2/chat/sessions` over the in-memory store + `InMemoryObjectStore`
//! (SV-10): the round trip, user isolation, and the promises a delete button
//! has to keep.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::objects::{InMemoryObjectStore, ObjectStore};
use savi_cloud::store::InMemoryStore;
use savi_cloud::{build_router, AppState};

fn app_with(objects: Option<Arc<dyn ObjectStore>>) -> axum::Router {
    app_on(objects, Arc::new(InMemoryStore::default()))
}

/// Record the scene-practice disclosure as accepted for these users. The
/// in-memory store's futures complete on their first poll, so a sync helper
/// can drive them without a runtime of its own.
fn with_consent(store: &InMemoryStore, users: &[&str]) {
    use savi_cloud::store::Store;
    use std::future::Future;
    use std::task::{Context, Poll, Waker};
    for user in users {
        let fut = store.put_setting(
            user,
            "chatConsent",
            serde_json::json!({
                "acceptedAtMs": 1,
                "version": savi_cloud::chat::CHAT_CONSENT_VERSION
            }),
            1,
        );
        let mut fut = std::pin::pin!(fut);
        match fut.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Ready(r) => {
                r.expect("seed consent");
            }
            Poll::Pending => panic!("the in-memory store never waits"),
        }
    }
}

fn app_on(
    objects: Option<Arc<dyn ObjectStore>>,
    store: Arc<InMemoryStore>,
) -> axum::Router {
    // Everyone these tests act as has accepted the disclosure; the one test
    // about refusing without it builds its own store.
    with_consent(&store, &["leon", "khalifa", "bob", "eve"]);
    app_on_unconsented(objects, store)
}

fn app_on_unconsented(
    objects: Option<Arc<dyn ObjectStore>>,
    store: Arc<InMemoryStore>,
) -> axum::Router {
    let state = Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        coverage_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        distribution_cache: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects,
        stt: None,
        seal_key: None,
        target_locks: Default::default(),
    });
    build_router(state)
}

fn app() -> (axum::Router, Arc<InMemoryObjectStore>) {
    let objects = Arc::new(InMemoryObjectStore::new());
    (app_with(Some(objects.clone())), objects)
}

async fn send(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, body)
}

fn req(
    method: &str,
    uri: &str,
    user: &str,
    body: Option<serde_json::Value>,
) -> Request<Body> {
    let b = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"));
    match body {
        Some(v) => b
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    }
}

fn scene(id: &str) -> serde_json::Value {
    json!({
        "id": id,
        "lang": "es",
        "title": "Check-in",
        "goal": "Check the suitcase through.",
        "targetLemmas": ["maleta", "facturar"],
        "coveredLemmas": ["maleta"],
        "turnCount": 4,
        "startedAtMs": 1_700_000_000_000i64,
        "transcript": { "beats": [{ "speaker": "agent",
             "say": "¿Su pasaporte?" }] }
    })
}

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

fn turn(seq: i32, say: &str) -> serde_json::Value {
    json!({
        "seq": seq,
        "part": { "lines": [{ "say": say }] },
        "coveredLemmas": ["maleta", "facturar"],
        "turnCount": seq + 1,
    })
}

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

/// The router, its objects, AND its store, for tests that have to reach
/// around the handlers the way someone with table access could.
fn app_and_store(
) -> (axum::Router, Arc<InMemoryObjectStore>, Arc<InMemoryStore>) {
    let objects = Arc::new(InMemoryObjectStore::new());
    let store = Arc::new(InMemoryStore::default());
    (app_on(Some(objects.clone()), store.clone()), objects, store)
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

/// Which object operation a [`GatedObjects`] stops at.
#[derive(Clone, Copy, PartialEq)]
enum Op {
    Put,
    Delete,
}

/// An object store that can stop ONE operation on one key until released —
/// the deterministic way to put a second request in the middle of a first.
/// It can also fail the next delete of a key, once.
#[derive(Default)]
struct GatedObjects {
    inner: InMemoryObjectStore,
    gate: std::sync::Mutex<Option<Gate>>,
    fail_delete: std::sync::Mutex<Option<String>>,
}

struct Gate {
    op: Op,
    key: String,
    reached: std::sync::mpsc::Sender<()>,
    release: std::sync::mpsc::Receiver<()>,
}

/// The two ends a test holds: wait for the stop, then let it go.
struct Paused {
    reached: std::sync::mpsc::Receiver<()>,
    release: std::sync::mpsc::Sender<()>,
}

impl Paused {
    async fn reached(&self) {
        // The handler blocks on a pool thread; waiting for it here must not
        // block the runtime the other request needs.
        tokio::task::block_in_place(|| {
            self.reached
                .recv_timeout(std::time::Duration::from_secs(10))
                .expect("the gated operation was never reached")
        });
    }
    fn release(&self) {
        self.release.send(()).unwrap();
    }
}

impl GatedObjects {
    fn pause(&self, op: Op, key: &str) -> Paused {
        let (reached_tx, reached_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        *self.gate.lock().unwrap() = Some(Gate {
            op,
            key: key.into(),
            reached: reached_tx,
            release: release_rx,
        });
        Paused {
            reached: reached_rx,
            release: release_tx,
        }
    }

    /// Stop here if this is the gated operation — once.
    fn checkpoint(&self, op: Op, key: &str) {
        let gate = {
            let mut slot = self.gate.lock().unwrap();
            match slot.as_ref() {
                Some(g) if g.op == op && g.key == key => slot.take(),
                _ => None,
            }
        };
        if let Some(g) = gate {
            g.reached.send(()).unwrap();
            g.release.recv().unwrap();
        }
    }
}

impl ObjectStore for GatedObjects {
    fn put(
        &self,
        key: &str,
        bytes: Vec<u8>,
        content_type: &str,
    ) -> Result<(), savi_cloud::objects::ObjectError> {
        self.checkpoint(Op::Put, key);
        self.inner.put(key, bytes, content_type)
    }
    fn get(
        &self,
        key: &str,
    ) -> Result<Option<Vec<u8>>, savi_cloud::objects::ObjectError> {
        self.inner.get(key)
    }
    fn delete(
        &self,
        key: &str,
    ) -> Result<(), savi_cloud::objects::ObjectError> {
        self.checkpoint(Op::Delete, key);
        let mut fail = self.fail_delete.lock().unwrap();
        if fail.as_deref() == Some(key) {
            *fail = None;
            return Err(savi_cloud::objects::ObjectError::Other(
                "injected".into(),
            ));
        }
        drop(fail);
        self.inner.delete(key)
    }
}

fn gated_app() -> (axum::Router, Arc<GatedObjects>) {
    let objects = Arc::new(GatedObjects::default());
    let app = app_on(
        Some(objects.clone() as Arc<dyn ObjectStore>),
        Arc::new(InMemoryStore::default()),
    );
    (app, objects)
}

/// Run one request on its own task, so a test can stop it part-way.
fn spawn(
    app: &axum::Router,
    req: Request<Body>,
) -> tokio::task::JoinHandle<(StatusCode, serde_json::Value)> {
    let app = app.clone();
    tokio::spawn(async move { send(&app, req).await })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_append_during_a_delete_does_not_orphan_its_turn() {
    // The reviewer's interleaving. DELETE read `part_count = 0`, deleted the
    // parts it knew of, and was paused at the head; an append for turn 0 then
    // succeeded; the delete finished. Both answered 200, GET answered 404 —
    // and `t0.json` sat in the bucket with nothing pointing at it.
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;

    let paused = objects.pause(Op::Delete, "chat/leon/race/head.json");
    let delete =
        spawn(&app, req("DELETE", "/v2/chat/sessions/race", "leon", None));
    paused.reached().await;

    let (status, body) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/race/turns",
            "leon",
            Some(turn(0, "Hola.")),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert_eq!(body["code"], "scene_deleted");

    paused.release();
    let (status, _) = delete.await.unwrap();
    assert_eq!(status, StatusCode::OK);
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
    let (status, _) =
        send(&app, req("GET", "/v2/chat/sessions/race", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_whose_object_lands_after_the_delete_removes_itself() {
    // The other half of the race: the append passed its check, then its
    // object write was slow, and the whole delete ran in between. Its object
    // lands after the cleanup — so only the append can remove it.
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;

    let paused = objects.pause(Op::Put, "chat/leon/race/t0.json");
    let append = spawn(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/race/turns",
            "leon",
            Some(turn(0, "Hola.")),
        ),
    );
    paused.reached().await;
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/race", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);

    paused.release();
    let (status, body) = append.await.unwrap();
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_head_write_during_a_delete_does_not_resurrect_the_scene() {
    // A re-plan's head write (or a stale tab's) used to upsert the row back
    // into existence after another device had deleted it.
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;

    let paused = objects.pause(Op::Put, "chat/leon/race/head.json");
    let resave = spawn(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    );
    paused.reached().await;
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/race", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);

    paused.release();
    let (status, body) = resave.await.unwrap();
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
    let (_, listed) =
        send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    assert_eq!(listed["sessions"], json!([]));

    // And afterwards, simply: a deleted scene's id cannot be saved again.
    let (status, body) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(objects.inner.keys().is_empty());
}

#[tokio::test]
async fn a_delete_that_failed_part_way_is_finished_by_repeating_it() {
    let (app, objects) = gated_app();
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
            Some(turn(0, "Hola.")),
        ),
    )
    .await;
    *objects.fail_delete.lock().unwrap() = Some("chat/leon/s1/t0.json".into());

    let (status, body) =
        send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert_eq!(body["code"], "scene_delete_incomplete");
    // Already gone from the learner's point of view...
    let (status, _) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!objects.inner.keys().is_empty());

    // ...and the retry finishes the job.
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
}

#[tokio::test]
async fn a_tombstone_keeps_no_text_of_the_scene() {
    use savi_cloud::store::Store;
    let (app, _objects, store) = app_and_store();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    let row = store.chat_session("leon", "s1").await.unwrap().unwrap();
    assert_eq!(row.title, "");
    assert_eq!(row.goal, "");
    assert_eq!(row.target_lemmas, "");
    assert_eq!(row.covered_lemmas, "");
}

#[tokio::test]
async fn nothing_is_stored_until_the_disclosure_is_accepted() {
    // Consent lived only in the UI: a client that skipped the screen, or a
    // build older than its wording, could store transcripts anyway.
    let objects = Arc::new(InMemoryObjectStore::new());
    let app = app_on_unconsented(
        Some(objects.clone()),
        Arc::new(InMemoryStore::default()),
    );
    let (status, body) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["code"], "consent_required");
    assert!(objects.keys().is_empty());
}

#[test]
fn the_client_records_the_consent_version_the_server_requires() {
    let ts = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/ui/src/lib/chat/chatConsent.ts");
    let Ok(src) = std::fs::read_to_string(&ts) else {
        eprintln!("skipping: {} not present", ts.display());
        return;
    };
    let want = format!(
        "export const CHAT_CONSENT_VERSION = {};",
        savi_cloud::chat::CHAT_CONSENT_VERSION
    );
    assert!(src.contains(&want), "chatConsent.ts must declare `{want}`");
}
