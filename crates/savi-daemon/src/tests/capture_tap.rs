use super::fixtures::{
    capture_test_env, capture_test_env_with_factory, post_json, send,
};
use super::*;

#[tokio::test]
async fn capture_start_reports_audio_states() {
    let env = capture_test_env();

    // Pre-SV-18 extension (no `audio` field) → legacy: tap NOT started.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-legacy" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["audio"]["state"], "legacy");

    // audio: false → disabled.
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-off", "audio": false }),
        ),
    )
    .await;
    assert_eq!(body["audio"]["state"], "disabled");

    // audio: true with a working source → recording.
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-on",
                 "audio": true,
                 "browser": "chrome" }),
        ),
    )
    .await;
    assert_eq!(body["audio"]["state"], "recording", "body: {body}");

    // Pause an in-flight request immediately after its status check.
    let first = body["captureId"].as_str().unwrap().to_owned();
    assert!(env.state.audio_engine.status(&first).0);

    // A second EXPLICIT start TAKES the tap. There is one tap, so something has
    // to lose, and `capture/start` is a person opening something to watch —
    // the strongest statement of intent the daemon gets.
    //
    // This used to assert "unavailable", and that was the bug: after a daemon
    // restart the incumbent is typically a session restored from disk whose
    // extension is still sending ops, so a freshly-opened Netflix page was
    // refused in favour of a tab nobody was looking at. Losing the tap costs
    // the displaced session nothing — preemption closes its open segment and
    // banks the audio.
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-second",
                 "audio": true }),
        ),
    )
    .await;
    assert_eq!(body["audio"]["state"], "recording", "body: {body}");
    let second = body["captureId"].as_str().expect("captureId").to_string();
    assert_eq!(
        env.state.audio_engine.live_capture_id().as_deref(),
        Some(second.as_str()),
        "the newest explicit start is the one holding the tap",
    );

    // Resume after takeover. There is no sequence cursor for the old
    // capture. A stale response would send clients into counter recovery.
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let batch = PlaybackStateBody {
        capture_id: first,
        playback_generation: None,
        seq: 1,
        ops: Vec::new(),
    };
    let reply = dispatch_playback(&env.state, manager, &batch).unwrap().0;
    assert_eq!(reply["staleSeq"], false, "{reply}");
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["audio"], "off");
    assert_eq!(reply["audioRequested"], true);
    assert!(reply.get("lastSeq").is_none());
    assert!(env.state.audio_engine.status(&second).0);
}

#[tokio::test]
async fn capture_start_reports_unavailable_when_the_tap_cannot_start() {
    let env = capture_test_env_with_factory(Box::new(|_| {
        struct Dead;
        impl crate::tap::CaptureSource for Dead {
            fn name(&self) -> &'static str {
                "dead"
            }
            fn start(&mut self) -> Result<(), crate::tap::CaptureError> {
                // Stands for every way a platform can decline: macOS < 14.4,
                // Windows < build 20348, permission denied, no adapter at all.
                Err(crate::tap::CaptureError::Unavailable(
                    "this OS is too old".into(),
                ))
            }
            fn stop(&mut self) {}
            fn poll_chunk(&mut self) -> Option<crate::tap::AudioChunk> {
                None
            }
        }
        Box::new(Dead)
    }));

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-dead", "audio": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "session still starts");
    assert_eq!(body["audio"]["state"], "unavailable");
    assert!(body["audio"]["reason"]
        .as_str()
        .unwrap()
        .contains("this OS is too old"));

    let id = body["captureId"].as_str().unwrap();
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    assert!(manager.is_active(id));
    assert!(env.state.audio_engine.live_capture_id().is_none());
    let (status, reply) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": id, "seq": 1,
                "ops": [{"op": "segment-start",
                    "segment": {"segmentId": "s0", "mediaTimeMs": 0,
                        "rate": 1.0}}]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply["audioRequested"], true);
    assert_eq!(reply["audio"], "off");
    assert_eq!(reply["staleSeq"], false);
    assert!(reply.get("lastSeq").is_none());
    let manifest = manager.root().join(id).join("manifest.json");
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest).unwrap()).unwrap();
    assert!(saved["segments"].as_array().unwrap().is_empty());

    // A failed re-arm must still allow a subtitles-only finish.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": id, "format": "srt",
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola\n"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, finished) = send(
        &env,
        post_json("/v2/capture/finish", serde_json::json!({"captureId": id})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{finished}");
    assert_eq!(finished["transcriptOnly"], true);
    assert_eq!(finished["totalLines"], 1);
    assert!(!manager.is_active(id));
}

#[tokio::test]
async fn capture_finish_waits_for_tap_startup() {
    use std::sync::mpsc;
    use std::time::Duration;

    // Pause the route between session registration and tap activation.
    let (entered, ready) = mpsc::channel();
    let (attempt, attempting) = mpsc::channel();
    let attempting = Mutex::new(attempting);
    let env = capture_test_env_with_factory(Box::new(move |_| {
        entered.send(()).unwrap();
        attempting
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(10))
            .unwrap();
        // Probe the actual lock. A delayed finisher cannot fake success.
        assert!(capture::lifecycle_lock("cap-start-finish-race")
            .try_lock()
            .is_err());
        Box::new(crate::tap::FakeCaptureSource::new(3))
    }));
    let state = env.state.clone();
    let id = "cap-start-finish-race";
    let finisher = std::thread::spawn(move || {
        ready.recv_timeout(Duration::from_secs(10)).unwrap();
        attempt.send(()).unwrap();
        claim_capture(&state, id, capture::FinishRequest::Client(None))
            .unwrap()
            .is_some()
    });
    let (_, reply) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": id, "audio": true }),
        ),
    )
    .await;
    assert_eq!(reply["audio"]["state"], "recording");
    assert!(finisher.join().unwrap());
    assert!(
        !capture::CaptureManager::global(&env.state.config.library_dir)
            .is_active(id)
    );
    assert!(!env.state.audio_engine.status(id).0);
}
