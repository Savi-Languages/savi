use super::capture_fixtures::dead_tap_factory;
use super::fixtures::{
    capture_test_env_with_factory, post_json, send, test_env, TestEnv,
};
use super::*;

/// Collect every warning the daemon reports, for assertions.
fn warning_recorder(env: &TestEnv) -> Arc<Mutex<Vec<crate::CaptureWarning>>> {
    let seen: Arc<Mutex<Vec<crate::CaptureWarning>>> =
        Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    env.state
        .set_warn_sink(Arc::new(move |w| sink.lock().unwrap().push(w)));
    seen
}

/// Segment ops on a session that ASKED for audio and has no live tap were
/// accepted as `ok: true, audio: "off"` and dropped on the floor — the branch
/// that reads "no phantom segments in the manifest".
///
/// That is right for a subtitles-only session and wrong for this one: the user
/// asked to record, nothing is recording, and every op vanishes in silence for
/// the rest of the episode. It is how a whole watched episode reached no take
/// at all with the extension still showing "capturing episode", and the only
/// trace on disk was a working dir that finished empty.
#[tokio::test]
async fn ops_dropped_because_the_tap_is_dead_are_reported_not_swallowed() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let warnings = warning_recorder(&env);

    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-ops-dropped",
             "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(
        body["audio"]["state"], "unavailable",
        "precondition: the tap declined"
    );

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id,
                "seq": 1,
                "ops": [{ "op": "segment-start",
                     "segment": { "segmentId": "s0",
                     "mediaTimeMs": 0,
                     "rate": 1.0 } }],
            }),
        ),
    )
    .await;

    assert_eq!(
        status,
        StatusCode::OK,
        "the client must not be failed mid-episode: {body}"
    );
    assert_eq!(body["audio"], "off");
    assert_eq!(
        body["audioRequested"], true,
        "the response has to distinguish 'audio was off' from 'audio was asked \
             for and is off': {body}"
    );
    let codes: Vec<String> = warnings
        .lock()
        .unwrap()
        .iter()
        .map(|w| w.code.clone())
        .collect();
    assert!(
        codes.iter().any(|c| c == "audio_requested_but_off"),
        "a session recording nothing while the user asked it to must say so: \
             {codes:?}"
    );
}

/// ...but only once. playback-state is posted continuously while watching, and
/// `report_warning` is deliberately un-rate-limited (its other callers fire
/// once per finished capture), so warning per op would bury every other
/// diagnostic under one episode's worth of noise.
#[tokio::test]
async fn the_dropped_ops_warning_fires_once_per_session_not_per_op() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let warnings = warning_recorder(&env);

    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-ops-once", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    for seq in 1..=5 {
        let (status, _) = send(
            &env,
            post_json(
                "/v2/capture/playback-state",
                serde_json::json!({
                    "captureId": capture_id,
                    "seq": seq,
                    "ops": [{ "op": "segment-start",
                         "segment": { "segmentId": format!("s{seq}"),
                         "mediaTimeMs": seq * 1000,
                         "rate": 1.0 } }],
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    let count = warnings
        .lock()
        .unwrap()
        .iter()
        .filter(|w| w.code == "audio_requested_but_off")
        .count();
    assert_eq!(count, 1, "five ops, one warning");
}

/// One alert per burst, not one per failed write.
///
/// A full disk fails EVERY write and the tap delivers audio continuously, so
/// the unrate-limited fault rate is tens per second — and the desktop sink is a
/// modal dialog. An alert the user has to dismiss forty times is worse than no
/// alert at all. The limit lives in the daemon so every producer inherits it
/// and it can be tested without a UI.
#[tokio::test]
async fn capture_faults_are_rate_limited_before_they_reach_the_user() {
    let env = test_env();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    {
        let seen = seen.clone();
        env.state.set_fault_sink(Arc::new(move |f| {
            seen.lock().unwrap().push(f.title)
        }));
    }

    for i in 0..40 {
        env.state.report_fault(crate::CaptureFault {
            code: "disk_full".into(),
            title: format!("disk full #{i}"),
            detail: "…".into(),
        });
    }
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen.len(),
        1,
        "a burst of failures is one piece of news: {seen:?}"
    );
    assert_eq!(
        seen[0], "disk full #0",
        "and it is the FIRST one — the rest are the same news"
    );
}

/// Installing a sink is idempotent: the first shell to claim the channel keeps
/// it, so a second install cannot silently redirect the user's alerts.
#[tokio::test]
async fn the_fault_sink_is_installed_once() {
    let env = test_env();
    let first: Arc<Mutex<u32>> = Arc::default();
    let second: Arc<Mutex<u32>> = Arc::default();
    {
        let (a, b) = (first.clone(), second.clone());
        env.state
            .set_fault_sink(Arc::new(move |_| *a.lock().unwrap() += 1));
        env.state
            .set_fault_sink(Arc::new(move |_| *b.lock().unwrap() += 1));
    }
    env.state.report_fault(crate::CaptureFault {
        code: "x".into(),
        title: "x".into(),
        detail: "y".into(),
    });
    assert_eq!(*first.lock().unwrap(), 1);
    assert_eq!(*second.lock().unwrap(), 0);
}
