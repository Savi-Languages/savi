use super::capture_fixtures::wait_for_capture_audio;
use super::fixtures::capture_test_env_with_factory;
use super::*;

#[tokio::test]
async fn capture_playback_state_reloads_banked_audio_after_restart() {
    let make_env = || {
        capture_test_env_with_factory(Box::new(|_| {
            Box::new(crate::capture_audio::tests::EndlessSource {
                running: false,
            })
        }))
    };
    let library = tempfile::tempdir().unwrap();
    let original = Arc::new(capture::CaptureManager::new(library.path()));
    let before = make_env();
    let start = |episode_id: &str| {
        serde_json::from_value(serde_json::json!({
            "episodeId": episode_id, "audio": true
        }))
        .unwrap()
    };
    let reply =
        start_capture(&before.state, &original, start("cap-restart"), None)
            .unwrap()
            .0;
    let capture_id = reply["captureId"].as_str().unwrap();
    assert_eq!(reply["audio"]["state"], "recording");
    let batch = |seq, ops| PlaybackStateBody {
        capture_id: capture_id.to_owned(),
        playback_generation: None,
        seq,
        ops,
    };
    let segment =
        |id: &str, media_time_ms| capture_audio::WireSegmentOp::Start {
            segment: capture_audio::WireSegmentMeta {
                segment_id: id.into(),
                media_time_ms,
                rate: 1.0,
            },
        };
    let dir = original.root().join(capture_id);
    let reply = apply_playback_state(
        &before.state,
        &original,
        batch(1, vec![segment("s0", 0)]),
        capture::CaptureWriter::Offline,
    )
    .unwrap()
    .0;
    assert_eq!(reply["ok"], true);
    wait_for_capture_audio(&dir.join("s0.wav")).await;
    before.state.audio_engine.stop(capture_id);
    let banked = std::fs::read(dir.join("s0.wav")).unwrap();
    drop(original);
    drop(before);

    // Exercise disk reload as well as replacing the engine.
    let reloaded = Arc::new(capture::CaptureManager::new(library.path()));
    reloaded.reload().unwrap();
    assert!(reloaded.is_active(capture_id));
    let after = make_env();
    for (seq, replay_id, fresh_id) in [(1, "s0", "s1"), (4, "s1", "s2")] {
        let replay_path = dir.join(format!("{replay_id}.wav"));
        let replay_bytes = std::fs::read(&replay_path).unwrap();
        assert!(replay_bytes.len() as u64 > capture_audio::WAV_HEADER_BYTES);
        let reply = apply_playback_state(
            &after.state,
            &reloaded,
            batch(seq, vec![segment(replay_id, 0)]),
            capture::CaptureWriter::Offline,
        )
        .unwrap()
        .0;
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["audio"], "recording");
        after.state.audio_engine.wait_for_commands(capture_id);
        let status = apply_playback_state(
            &after.state,
            &reloaded,
            batch(seq + 1, vec![]),
            capture::CaptureWriter::Offline,
        )
        .unwrap()
        .0;
        assert_eq!(status.get("openSegment"), Some(&serde_json::Value::Null));
        assert_eq!(std::fs::read(&replay_path).unwrap(), replay_bytes);

        // The legacy client contract cuts a fresh segment at the live playhead
        // when a keepalive reports a different openSegment.
        let reply = apply_playback_state(
            &after.state,
            &reloaded,
            batch(seq + 2, vec![segment(fresh_id, 9000)]),
            capture::CaptureWriter::Offline,
        )
        .unwrap()
        .0;
        assert_eq!(reply["ok"], true);
        wait_for_capture_audio(&dir.join(format!("{fresh_id}.wav"))).await;

        let other = start_capture(
            &after.state,
            &reloaded,
            start("cap-restart-takeover"),
            None,
        )
        .unwrap()
        .0;
        assert_eq!(other["audio"]["state"], "recording");
        after
            .state
            .audio_engine
            .stop(other["captureId"].as_str().unwrap());
        assert_eq!(std::fs::read(&replay_path).unwrap(), replay_bytes);
        assert_eq!(std::fs::read(dir.join("s0.wav")).unwrap(), banked);
    }
}
