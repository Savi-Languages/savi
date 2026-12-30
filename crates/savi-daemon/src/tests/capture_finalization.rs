use super::capture_fixtures::{
    codes, dead_tap_factory, event_recorder, send_subtitles,
    start_capture_expecting_audio, wait_for_capture_audio,
};
use super::fixtures::{
    capture_test_env, capture_test_env_with_factory, post_json, send, TOKEN,
};
use super::*;

/// A finish must not depend on the client staying connected.
///
/// Everything that makes a finish REAL — reclaiming the working dir, logging
/// the outcome, the analytics event, the failure marker — used to live after
/// `spawn_blocking(...).await` in the request handler. `spawn_blocking` cannot
/// be cancelled, so when axum dropped the handler the stitch still ran to
/// completion and produced its take.m4a; the bookkeeping simply never
/// happened. The result on disk was a session removed from the manager, a
/// working directory nobody reclaimed, and not one line of output — the exact
/// state a real 45-minute capture was found in, 76 wav files and 106 MB of
/// audio still sitting in `.capture/`.
///
/// The client is an MV3 service worker, which the browser tears down on its
/// own schedule; a condense over dozens of segments outlives it. So this is
/// not a rare race, it is what a long episode does.
#[tokio::test]
async fn a_finish_completes_even_if_the_client_goes_away() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let seen = event_recorder(&env);
    let capture_id =
        start_capture_expecting_audio(&env, "netflix:disconnect").await;
    send_subtitles(&env, &capture_id).await;

    {
        // Poll the request once so the work starts, then DROP it — what axum
        // does to a handler whose client has gone.
        let fut = send(
            &env,
            post_json(
                "/v2/capture/finish",
                serde_json::json!({ "captureId": capture_id }),
            ),
        );
        tokio::pin!(fut);
        // ZERO, not a millisecond: the drop has to land while the blocking
        // task is still queued, which is the whole scenario. A millisecond is
        // enough for a filesystem-only finish to complete, and the test then
        // passes against the very bug it exists to catch.
        let _ = tokio::time::timeout(std::time::Duration::ZERO, &mut fut).await;
    }

    // The stored event precedes complete_finish on the blocking pool.
    // Give both outcomes the same deadline, even after a client disconnect.
    let dir = capture::CaptureManager::global(&env.state.config.library_dir)
        .root()
        .join(&capture_id);
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let stored = seen
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.code.starts_with("capture_stored"));
        if stored && !dir.try_exists().expect("inspect capture directory") {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "capture finish incomplete after disconnect, events {:?}, \
             directory {dir:?} exists: {:?}",
            codes(&seen.lock().unwrap()),
            dir.try_exists()
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

/// A transcript-only finish has to say WHETHER audio was wanted. Without it the
/// client cannot tell "subtitles-only session, saved as intended" from "you
/// asked me to record and I recorded nothing" — and it called both of them
/// "episode saved".
#[tokio::test]
async fn transcript_only_finish_says_whether_audio_was_asked_for() {
    let env = capture_test_env_with_factory(dead_tap_factory());
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-wanted-audio",
             "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({ "captureId": capture_id,
                 "content": "1\n00:00:00,500 --> 00:00:02,000\nhi\n",
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["transcriptOnly"], true);
    assert_eq!(
        body["audioRequested"], true,
        "audio was requested and none arrived — the client must be able to say \
             so: {body}"
    );
}

#[tokio::test]
async fn capture_finish_allows_unrelated_subtitles_during_recorder_close() {
    use std::time::Duration;

    let env = capture_test_env();
    let id = "cap-finish-slow-close";
    let other = "cap-finish-unrelated";
    let start = |episode_id: &str| {
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode_id, "audio": false }),
        )
    };
    let subtitles = |capture_id: &str| {
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id, "format": "srt",
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola\n"
            }),
        )
    };
    assert_eq!(send(&env, start(id)).await.0, StatusCode::OK);
    assert_eq!(send(&env, start(other)).await.0, StatusCode::OK);
    assert_eq!(send(&env, subtitles(id)).await.0, StatusCode::OK);

    let (entered, closing) = tokio::sync::oneshot::channel();
    let entered = Mutex::new(Some(entered));
    let (resume, paused) = std::sync::mpsc::channel();
    let paused = Mutex::new(paused);
    let on_close = Arc::new(move |_: &str, _: u64| {
        entered.lock().unwrap().take().unwrap().send(()).unwrap();
        paused
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
    });
    env.state
        .audio_engine
        .start(
            id,
            Box::new(capture_audio::tests::EndlessSource { running: false }),
            on_close,
        )
        .unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let path = scratch.path().join("segment.wav");
    assert!(
        env.state
            .audio_engine
            .apply_ops(
                id,
                1,
                [capture_audio::EngineOp::Begin {
                    segment_id: "s0".into(),
                    path: path.clone()
                }],
            )
            .applied
    );
    wait_for_capture_audio(&path).await;

    let finish = post_capture_finish(
        State(env.state.clone()),
        Json(CaptureFinishBody {
            capture_id: id.into(),
            playback_generation: None,
        }),
    );
    let finish = tokio::spawn(finish);
    tokio::time::timeout(Duration::from_secs(2), closing)
        .await
        .unwrap()
        .unwrap();

    let restart = send(&env, start(id));
    tokio::pin!(restart);
    let same_id_waited =
        tokio::time::timeout(Duration::from_millis(50), &mut restart)
            .await
            .is_err();
    let other_subtitles = tokio::time::timeout(
        Duration::from_secs(2),
        send(&env, subtitles(other)),
    )
    .await;
    resume.send(()).unwrap();
    assert!(same_id_waited);
    assert_eq!(other_subtitles.unwrap().0, StatusCode::OK);
    assert_eq!(finish.await.unwrap().unwrap().0["transcriptOnly"], true);
    assert_eq!(restart.await.0, StatusCode::OK);
}

#[tokio::test]
async fn capture_older_finish_cannot_replace_a_newer_published_transcript() {
    let env = capture_test_env();
    let id = "cap-overlapping-transcript";
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let start = || {
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": id, "audio": false }),
        )
    };
    let subs = |text| {
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": id,
                "format": "srt",
                "content": format!("1\n00:00:01,000 --> 00:00:02,000\n{text}\n")
            }),
        )
    };
    assert_eq!(send(&env, start()).await.0, StatusCode::OK);
    assert_eq!(send(&env, subs("older")).await.0, StatusCode::OK);
    let (old, permit) =
        claim_capture(&env.state, id, capture::FinishRequest::Client(None))
            .unwrap()
            .unwrap();
    let generation = old.segment_generation;

    // Hold the older finish between claim and publication until the newer
    // route has returned and released its own permit.
    assert_eq!(send(&env, start()).await.0, StatusCode::OK);
    assert_eq!(send(&env, subs("newer")).await.0, StatusCode::OK);
    let (status, body) = send(
        &env,
        post_json("/v2/capture/finish", serde_json::json!({ "captureId": id })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["transcriptOnly"], true);
    let dir = manager.root().join(id);
    assert!(dir.exists(), "the older finish still holds its permit");

    let transcript = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join(id)
        .join("subtitles.srt");
    let published = std::fs::read_to_string(&transcript).unwrap();
    assert!(published.contains("newer"));
    let old_reply = finish_claimed_capture(&env.state, manager, old)
        .await
        .unwrap();
    assert_eq!(old_reply["transcriptOnly"], true);
    capture::complete_finish(manager, id, permit, Some(generation));
    assert_eq!(std::fs::read_to_string(transcript).unwrap(), published);
    assert!(
        !dir.exists(),
        "the final permit release reclaims the working dir"
    );
}

#[tokio::test]
async fn finish_with_subtitles_but_no_audio_is_transcript_only() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-transcript-only",
                 "audio": false }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola \
                     mundo\n\n2\n00:00:03,000 --> 00:00:04,000\nadiós\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["transcriptOnly"], true);
    assert_eq!(body["totalLines"], 2);

    // The track landed where the episode-gist reads it, and the working dir
    // is gone (like a normal finish).
    let transcript = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join(&capture_id)
        .join("subtitles.srt");
    assert!(transcript.exists());
    let session_dir =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id);
    assert!(!session_dir.exists(), "working dir must be cleaned up");

    // Finishing twice stays a clean 404.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn capture_finish_without_subtitles_is_a_clear_400() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-nosubs" }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/v2/capture/chunk?captureId={capture_id}\
             &segmentId=s0&mediaTimeMs=0&rate=1"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::from(vec![0u8; 16]))
        .unwrap();
    let (status, _) = send(&env, req).await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["error"].as_str().unwrap().contains("subtitles"),
        "body: {body}"
    );
}
