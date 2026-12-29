use super::fixtures::{get, post_json, send, test_env};
use super::*;

pub(super) fn session_body(id: &str, engaged_ms: i64) -> serde_json::Value {
    let started = 1_753_189_200_000_i64;
    serde_json::json!({
        "id": id,
        "kind": "watch",
        "lang": "xx",
        "source": "watch:netflix:81234567",
        "engagedMs": engaged_ms,
        "startedAtMs": started,
        "endedAtMs": started + engaged_ms,
        "tzOffsetMin": -180,
    })
}

#[tokio::test]
async fn session_stores_engaged_time_verbatim() {
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json("/v2/events/session", session_body("s1", 120_000)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["stored"], true);
    assert_eq!(body["engagedMs"], 120_000);

    let store = env.state.store.lock().unwrap();
    let pending = store.outbox(None).pending_sessions(10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].kind, savi_core::engagement::ActivityKind::Watch);
    assert_eq!(pending[0].engaged_ms, 120_000);
    assert_eq!(pending[0].source.as_deref(), Some("watch:netflix:81234567"));
    // The capture-time offset must survive — it can never be reconstructed.
    assert_eq!(pending[0].tz_offset_min, -180);
}

#[tokio::test]
async fn session_speech_stats_ride_the_route_to_the_outbox() {
    // SV-30 measured WPM, blackboxed across the whole local half: POST with
    // speech stats → stored → drained with the fields intact. An unknown
    // glossMode from a newer client degrades to absent instead of 4xx-ing.
    let env = test_env();

    let mut with_stats = session_body("s1", 120_000);
    with_stats["speakingMs"] = serde_json::json!(80_000);
    with_stats["spokenTokenCount"] = serde_json::json!(210);
    with_stats["glossMode"] = serde_json::json!("glossed");
    let (status, _) =
        send(&env, post_json("/v2/events/session", with_stats)).await;
    assert_eq!(status, StatusCode::OK);

    let mut unknown_mode = session_body("s2", 60_000);
    unknown_mode["glossMode"] = serde_json::json!("subliminal");
    let (status, _) =
        send(&env, post_json("/v2/events/session", unknown_mode)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, batch) = send(&env, get("/v2/outbox?limit=500")).await;
    let sessions = batch["sessions"].as_array().unwrap();
    let s1 = sessions.iter().find(|s| s["id"] == "s1").unwrap();
    assert_eq!(s1["speakingMs"], 80_000);
    assert_eq!(s1["spokenTokenCount"], 210);
    assert_eq!(s1["glossMode"], "glossed");
    let s2 = sessions.iter().find(|s| s["id"] == "s2").unwrap();
    assert!(
        s2.get("speakingMs").is_none_or(|v| v.is_null()),
        "no stats sent, none invented"
    );
    assert!(
        s2.get("glossMode").is_none_or(|v| v.is_null()),
        "unknown mode never stored"
    );
}

#[tokio::test]
async fn session_is_idempotent_on_the_client_id() {
    // The client owns the id precisely so a retry after a dropped response
    // lands on the same row instead of double-crediting minutes of learning.
    let env = test_env();

    for _ in 0..3 {
        let (status, _) = send(
            &env,
            post_json("/v2/events/session", session_body("dup", 60_000)),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    let store = env.state.store.lock().unwrap();
    let pending = store.outbox(None).pending_sessions(10).unwrap();
    assert_eq!(pending.len(), 1, "three posts, one row");
    assert_eq!(pending[0].engaged_ms, 60_000, "credit is not summed");
}

#[tokio::test]
async fn session_clamps_instead_of_rejecting() {
    let env = test_env();

    // An hour of credit inside a 5-minute-capped session.
    let mut over = session_body("over", 60 * 60_000);
    over["endedAtMs"] = serde_json::json!(1_753_189_200_000_i64 + 60 * 60_000);
    let (status, body) =
        send(&env, post_json("/v2/events/session", over)).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "clamped, never rejected — a 4xx would wedge the outbox"
    );
    assert_eq!(body["engagedMs"], savi_core::engagement::MAX_SESSION_MS);

    // Zero credit: accepted so the client acks, but nothing is kept.
    let (status, body) = send(
        &env,
        post_json("/v2/events/session", session_body("empty", 0)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["stored"], false);

    let store = env.state.store.lock().unwrap();
    let pending = store.outbox(None).pending_sessions(10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, "over");
}

#[tokio::test]
async fn session_rejects_an_unknown_kind_a_blank_id_and_missing_auth() {
    let env = test_env();

    let mut bad_kind = session_body("k", 1_000);
    bad_kind["kind"] = serde_json::json!("skimming");
    let (status, _) =
        send(&env, post_json("/v2/events/session", bad_kind)).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "an unknown kind is a client bug, not data"
    );

    let (status, _) = send(
        &env,
        post_json("/v2/events/session", session_body("  ", 1_000)),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/events/session")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(session_body("s", 1_000).to_string()))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    assert!(env
        .state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .pending_sessions(10)
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_session_reaches_the_cloud_through_the_outbox() {
    // Blackbox the whole local half of the sync path: write → drain → ack.
    let env = test_env();

    send(
        &env,
        post_json("/v2/events/session", session_body("s1", 90_000)),
    )
    .await;

    let (status, batch) = send(&env, get("/v2/outbox?limit=500")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(batch["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(batch["sessions"][0]["engagedMs"], 90_000);
    assert_eq!(batch["sessions"][0]["kind"], "watch");
    assert_eq!(batch["sessions"][0]["tzOffsetMin"], -180);

    let (status, _) = send(
        &env,
        post_json(
            "/v2/outbox/ack",
            serde_json::json!({ "sessionIds": ["s1"] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, drained) = send(&env, get("/v2/outbox?limit=500")).await;
    assert!(
        drained["sessions"].as_array().unwrap().is_empty(),
        "acked rows leave the outbox"
    );
}
