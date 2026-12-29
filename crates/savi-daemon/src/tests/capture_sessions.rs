use super::fixtures::{capture_test_env, get, post_json, send};
use super::*;

/// The read side of the capture lifecycle. Without it a client's own record is
/// the only answer available, and the daemon can invalidate that record at any
/// time by sweeping an idle session — which is exactly how the extension came
/// to refuse a new capture because of one finished hours earlier.
///
/// The manager is process-global and shared with every other test in this file,
/// so assert only on THIS episode's presence, never on the size of the list.
#[tokio::test]
async fn capture_state_reports_open_sessions_and_forgets_finished_ones() {
    let env = capture_test_env();
    let episode = "cap-state-probe";

    let has_episode = |body: &serde_json::Value| -> bool {
        body["active"]
            .as_array()
            .expect("active must always be an array")
            .iter()
            .any(|s| s["episodeId"] == episode)
    };

    // Nothing started yet — the endpoint answers, and answers "not this one".
    let (status, body) = send(&env, get("/v2/capture/state")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!has_episode(&body), "episode present before start: {body}");

    let (status, started) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = started["captureId"].as_str().unwrap().to_string();

    // Open: reported, and carrying the id the extension would need to
    // reconcile.
    let (_, body) = send(&env, get("/v2/capture/state")).await;
    assert!(has_episode(&body), "episode missing while open: {body}");
    let entry = body["active"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["episodeId"] == episode)
        .unwrap()
        .clone();
    assert_eq!(entry["captureId"], capture_id);

    // Finishing drops it. This is the transition the extension could not see:
    // its own record said "capturing" from here on, forever.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert!(
        status.is_success() || status.is_client_error(),
        "unexpected finish status {status}"
    );

    let (_, body) = send(&env, get("/v2/capture/state")).await;
    assert!(
        !has_episode(&body),
        "episode still reported after finish: {body}"
    );
}

/// The sweep is the case that actually bit: nobody called finish, the daemon
/// decided on its own, and every client still believed the capture was live.
#[tokio::test]
async fn capture_state_stops_reporting_a_session_the_daemon_swept() {
    let env = capture_test_env();
    let episode = "cap-state-swept";

    let (_, started) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode }),
        ),
    )
    .await;
    let capture_id = started["captureId"].as_str().unwrap().to_string();

    let manager =
        crate::capture::CaptureManager::global(&env.state.config.library_dir);
    assert!(manager.is_active(&capture_id));

    // Age only this session, then reap with a real threshold — a zero threshold
    // would reap other tests' live sessions out from under them.
    manager
        .backdate_activity(&capture_id, std::time::Duration::from_secs(3600));
    let idle = manager.idle_ids(std::time::Duration::from_secs(600));
    assert!(
        idle.contains(&capture_id),
        "own session not reported idle: {idle:?}"
    );
    let _ = manager.take(&capture_id);

    let (_, body) = send(&env, get("/v2/capture/state")).await;
    let still_there = body["active"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["episodeId"] == episode);
    assert!(
        !still_there,
        "swept session still reported as active: {body}"
    );
}

#[tokio::test]
async fn capture_start_twice_returns_same_capture_id_and_resumes() {
    // Route-level resume contract: the captureId is `safe(episodeId)`, so two
    // `capture/start` calls for the same episode return the SAME id (and the
    // second resumes the existing session rather than minting a new one). The
    // segment-accumulation half of resume is proven against a dedicated root
    // in capture.rs's `start_twice_with_same_episode_resumes_and_accumulates_
    // segments` (the global-manager OnceLock makes filesystem assertions here
    // shared-state-dependent, so we keep this test to the deterministic id
    // contract).
    let env = capture_test_env();

    let start = |show: &str| {
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "netflix:resume-me",
                "show": show,
                "title": "Half Watched",
                "lang": "xx"
            }),
        )
    };

    let (status, body) = send(&env, start("Resume Show")).await;
    assert_eq!(status, StatusCode::OK);
    let first = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(first, "netflix_resume-me", "captureId = safe(episodeId)");

    // Re-starting the SAME episode returns the SAME captureId (resume), not a
    // fresh random session — this is what makes "watch half today, half
    // tomorrow" land in one working dir.
    let (status, body) = send(&env, start("Resume Show")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["captureId"].as_str().unwrap(),
        first,
        "same episode → same captureId"
    );
}
