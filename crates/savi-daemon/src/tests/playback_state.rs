use super::fixtures::{
    capture_test_env, capture_test_env_with_factory, post_json, send,
};
use super::*;

#[tokio::test]
async fn playback_state_resume_survives_idle_claim_and_stale_start() {
    use std::time::{Duration, Instant};
    let env = capture_test_env_with_factory(Box::new(|_| {
        Box::new(capture_audio::tests::EndlessSource { running: false })
    }));
    let start =
        serde_json::json!({ "episodeId": "cap-idle-recovery", "audio": true });
    let (_, body) =
        send(&env, post_json("/v2/capture/start", start.clone())).await;
    let id = body["captureId"].as_str().unwrap();
    let route = "/v2/capture/playback-state";
    let (_, initial) = send(
        &env,
        post_json(
            route,
            serde_json::json!({
                "captureId": id, "seq": 50, "ops": []
            }),
        ),
    )
    .await;
    assert_eq!(initial["ok"], true);

    // Pause the sweep after enumeration, as if finishing another episode.
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let limit = Duration::from_secs(10);
    manager.backdate_activity(id, limit * 2);
    let candidate = manager
        .idle_ids(limit)
        .into_iter()
        .find(|s| s == id)
        .unwrap();
    let (_, resumed) = send(&env, post_json("/v2/capture/start", start)).await;
    assert_eq!(resumed["captureId"], id);
    let batch = |seq: u64, ms: i64, rate: f32| {
        serde_json::json!({
            "captureId": id, "seq": seq,
            "ops": [{"op": "segment-start", "segment": {
                "segmentId": "s0", "mediaTimeMs": ms, "rate": rate
            }}]
        })
    };
    let (_, stale) = send(&env, post_json(route, batch(1, 10000, 1.0))).await;
    assert_eq!(stale["lastSeq"], 50);
    assert_eq!(stale["staleSeq"], true);
    assert!(claim_capture(
        &env.state,
        &candidate,
        capture::FinishRequest::Idle(limit)
    )
    .unwrap()
    .is_none());
    assert!(manager.is_active(id));
    assert!(env.state.audio_engine.status(id).0);

    let path = manager.root().join(id).join("manifest.json");
    let manifest = || -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap()
    };
    assert!(manifest()["segments"].as_array().unwrap().is_empty());
    let (_, accepted) =
        send(&env, post_json(route, batch(51, 60000, 1.5))).await;
    assert_eq!(accepted["ok"], true);
    let saved = manifest();
    let segment = &saved["segments"][0];
    assert_eq!(segment["mediaTimeMs"], 60000);
    assert_eq!(segment["rate"], 1.5);
    let wav = path.with_file_name(segment["file"].as_str().unwrap());
    let until = Instant::now() + Duration::from_secs(15);
    while std::fs::metadata(&wav).unwrap().len() <= 44 {
        assert!(Instant::now() < until, "no recovered audio");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (session, _permit) =
        claim_capture(&env.state, id, capture::FinishRequest::Client(None))
            .unwrap()
            .unwrap();
    let data = std::fs::read(wav).unwrap();
    assert_eq!(session.segments[0].bytes, data.len() as u64);
    let payload = u32::from_le_bytes(data[40..44].try_into().unwrap());
    assert_eq!(payload as usize, data.len() - 44, "WAV must be finalized");
}

#[tokio::test]
async fn playback_state_registers_wav_segments_and_guards_seq() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-playback", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(body["audio"]["state"], "recording");

    let ops = serde_json::json!({
        "captureId": capture_id,
        "seq": 1,
        "ops": [
            {"op": "segment-start",
                 "segment": {"segmentId": "s0",
                 "mediaTimeMs": 100,
                 "rate": 1.5}},
            {"op": "segment-end"}
        ]
    });
    let (status, body) =
        send(&env, post_json("/v2/capture/playback-state", ops.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true, "body: {body}");
    assert_eq!(body["audio"], "recording");

    // The segment landed in the session manifest as a wav file with its
    // media-time/rate stamps. (The manager root is process-global — resolve
    // through it, not this env's library dir.)
    let manifest_path =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id)
            .join("manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&manifest_path).unwrap())
            .unwrap();
    let segments = manifest["segments"].as_array().unwrap();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0]["segmentId"], "s0");
    assert_eq!(segments[0]["file"], "s0.wav");
    assert_eq!(segments[0]["mediaTimeMs"], 100);
    assert_eq!(segments[0]["rate"], 1.5);
    // ...and the file it names exists from this moment — a restart that
    // reloads this manifest can never find a ghost. (The fake tap yields no
    // audio, so it stays the empty placeholder `begin_local_segment` created.)
    assert!(
        manifest_path.with_file_name("s0.wav").exists(),
        "manifest names s0.wav but it is not on disk — the restart-ghost bug"
    );

    // A replayed (same-seq) batch is dropped whole.
    let (_, body) =
        send(&env, post_json("/v2/capture/playback-state", ops)).await;
    assert_eq!(body["ok"], false);
    assert_eq!(body["staleSeq"], true);
    assert_eq!(
        body["lastSeq"], 1,
        "stale replies expose the accepted cursor"
    );
    // Even a dropped batch reports reality: the ops above ended the segment.
    assert!(body["openSegment"].is_null(), "body: {body}");

    let (_, resumed) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-playback", "audio": true }),
        ),
    )
    .await;
    assert_eq!(resumed["captureId"], capture_id);
    let (_, stale) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": capture_id, "seq": 1, "ops": [] }),
        ),
    )
    .await;
    assert_eq!(stale["staleSeq"], true);
    assert_eq!(stale["lastSeq"], 1);
    let next = stale["lastSeq"].as_u64().unwrap() + 1;
    let (_, recovered) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id, "seq": next, "ops": []
            }),
        ),
    )
    .await;
    assert_eq!(recovered["ok"], true);
    assert_eq!(recovered["lastSeq"], next);

    // Unknown capture → 200 with sessionGone: the extension's cue to drop
    // stale bookkeeping and restart (the session may have been auto-finished
    // by the orphan sweep behind its back).
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": "nope", "seq": 1, "ops": [] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], false);
    assert_eq!(body["sessionGone"], true);
}

/// The response names the segment actually being recorded.
///
/// The client re-asserts its open segment every 5 s, and until this field
/// existed it had no way to learn that the recorder had closed that segment
/// underneath it (liveness timeout, or a refused re-open). It went on asserting
/// a dead segment, and nothing was recorded again until its next pause or
/// seek — potentially many minutes of watching later. Seeing a mismatch, the
/// client now cuts a fresh segment at the live playhead.
#[tokio::test]
async fn playback_state_reports_which_segment_is_open() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-open-seg", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let batch = |seq: u64, ops: serde_json::Value| {
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({ "captureId": capture_id,
                 "seq": seq,
                 "ops": ops }),
        )
    };

    let (_, body) = send(
        &env,
        batch(
            1,
            serde_json::json!([
                {"op": "segment-start",
                     "segment": {"segmentId": "s0",
                     "mediaTimeMs": 0,
                     "rate": 1.0}}
            ]),
        ),
    )
    .await;
    assert_eq!(body["audio"], "recording");
    // The engine consumes commands on its own thread, so the field can lag the
    // batch that opened the segment by a poll. A keepalive — which is the only
    // thing the client acts on — always sees a settled answer.
    let opened =
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            for seq in 2.. {
                let (_, body) =
                    send(&env, batch(seq, serde_json::json!([]))).await;
                if body["openSegment"] == "s0" {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        })
        .await
        .unwrap_or(false);
    assert!(opened, "the open segment should be reported as s0");

    // Ending it clears the field — the signal the client acts on.
    let (_, body) = send(
        &env,
        batch(1000, serde_json::json!([{"op": "segment-end"}])),
    )
    .await;
    assert_eq!(body["ok"], true, "body: {body}");
    let cleared =
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            for seq in 1001.. {
                let (_, body) =
                    send(&env, batch(seq, serde_json::json!([]))).await;
                if body["openSegment"].is_null() {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        })
        .await
        .unwrap_or(false);
    assert!(
        cleared,
        "a closed segment must not still be reported as open"
    );
}
