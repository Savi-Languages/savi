use super::fixtures::{
    capture_test_env, ffmpeg_available, get, post_json, send, TOKEN,
};
use super::*;

/// A browser quit/crash never sends capture/finish. The sweeper finishes the
/// idle session exactly like an explicit finish would, and later ops from a
/// stale extension get a clean `sessionGone` signal instead of an error.
#[tokio::test]
async fn orphan_sweep_finishes_idle_sessions_and_ops_report_session_gone() {
    if !ffmpeg_available() {
        eprintln!("skipping orphan sweep test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();

    // Open a capture (start + one audio segment + subtitles), NO finish.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:orphan-ep",
                 "show": "Orphan Show",
                 "title": "Ep",
                 "lang": "xx" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let work = tempfile::tempdir().unwrap();
    let wav = work.path().join("seg.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-y"])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    let chunk = Request::builder()
        .method("POST")
        .uri(format!(
            "/v2/capture/chunk?captureId={capture_id}\
             &segmentId=s0&mediaTimeMs=0&rate=1"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "audio/wav")
        .body(Body::from(std::fs::read(&wav).unwrap()))
        .unwrap();
    let (status, _) = send(&env, chunk).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:01,500\nhola\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);

    // A fresh session survives a generous sweep untouched.
    sweep_orphan_captures(&env.state, std::time::Duration::from_secs(3600))
        .await;
    assert!(
        manager.is_active(&capture_id),
        "active session must not be reaped early"
    );

    // Age THIS session past the threshold (the manager is process-global —
    // a zero-threshold sweep would reap other tests' live sessions too).
    manager
        .backdate_activity(&capture_id, std::time::Duration::from_secs(7200));
    sweep_orphan_captures(&env.state, std::time::Duration::from_secs(3600))
        .await;
    assert!(
        !manager.is_active(&capture_id),
        "idle session auto-finished"
    );
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    assert!(
        listing["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == "Orphan Show/Ep"),
        "auto-finish produced the episode: {listing}"
    );

    // A stale extension's ops now get sessionGone (200) — its cue to restart.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": capture_id, "seq": 1, "ops": [] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], false);
    assert_eq!(body["sessionGone"], true);
}

/// The sweep releases even an EMPTY session (nothing to finish) so it can't
/// block audio sync forever; its working dir stays for a future resume.
#[tokio::test]
async fn orphan_sweep_releases_an_empty_session() {
    let env = capture_test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:empty-orphan",
                 "title": "Ep",
                 "lang": "xx" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    manager
        .backdate_activity(&capture_id, std::time::Duration::from_secs(7200));
    sweep_orphan_captures(&env.state, std::time::Duration::from_secs(3600))
        .await;
    assert!(!manager.is_active(&capture_id), "empty session released");
}
