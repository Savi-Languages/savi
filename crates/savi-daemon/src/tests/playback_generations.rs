use super::fixtures::{capture_test_env, post_json, send};
use super::*;

/// After a resume, segments are namespaced apart — but the client is still
/// answered in ITS numbering.
///
/// The extension renumbers from `s0` on every `capture/start`, so a re-entered
/// episode's `s0` used to land on the previous run's segment: same wav, and the
/// previous run's media time. A real 47-minute episode came out with 11 minutes
/// of the second sitting filed under the first sitting's timestamps, and a
/// 15-minute hole where that audio belonged.
///
/// The reply must NOT leak the namespaced key. The client compares
/// `openSegment` against its own `segmentId`; answering `g1-s0` to a client
/// that said `s0` is a permanent mismatch, so it would re-anchor every few
/// seconds and shred the capture into fragments.
#[tokio::test]
async fn a_resumed_capture_namespaces_segments_but_answers_in_client_ids() {
    let env = capture_test_env();
    let start = || {
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:resume-seg",
                 "audio": true }),
        )
    };
    let (_, body) = send(&env, start()).await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let seg = |seq: u64, media: i64| {
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id,
                "seq": seq,
                "ops": [{"op": "segment-start",
                     "segment": {"segmentId": "s0",
                     "mediaTimeMs": media,
                     "rate": 1.0}}]
            }),
        )
    };

    // First sitting: the opening of the episode.
    let (status, body) = send(&env, seg(1, 0)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    // The user backs out and comes straight back in: same episode, so the same
    // captureId resumes — and the extension's numbering has restarted at s0.
    let (_, body) = send(&env, start()).await;
    assert_eq!(body["captureId"], capture_id.as_str());
    let (status, body) = send(&env, seg(2, 1_122_000)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let manifest_path =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id)
            .join("manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&manifest_path).unwrap())
            .unwrap();
    let segments = manifest["segments"].as_array().unwrap();
    assert_eq!(
        segments.len(),
        2,
        "the resumed run gets its own segment: {manifest}"
    );
    assert_eq!(segments[0]["mediaTimeMs"], 0);
    assert_eq!(
        segments[1]["mediaTimeMs"], 1_122_000,
        "not the first run's time"
    );
    assert_ne!(segments[0]["file"], segments[1]["file"], "and its own wav");

    // The reply speaks the client's language.
    let settled =
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            for s in 3.. {
                let (_, body) = send(&env, seg(s, 1_122_000)).await;
                if body["openSegment"] == "s0" {
                    return true;
                }
                if body["openSegment"].is_string() {
                    panic!("leaked the namespaced key to the client: {body}");
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            false
        })
        .await
        .unwrap_or(false);
    assert!(
        settled,
        "the open segment must be reported as the client's `s0`"
    );
}

#[tokio::test]
async fn playback_state_rejects_delayed_batches_after_same_id_start() {
    let env = capture_test_env();
    let start = || {
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "cap-playback-generation",
                "audio": true,
                "requirePlaybackGeneration": true
            }),
        )
    };
    let (_, first) = send(&env, start()).await;
    let capture_id = first["captureId"].as_str().unwrap();
    let first_gen = first["playbackGeneration"].as_str().unwrap();
    let batch = |generation: Option<&str>, seq, time, rate| {
        let mut body = serde_json::json!({
            "captureId": capture_id, "seq": seq,
            "ops": [{"op": "segment-start", "segment": {
                "segmentId": "s0", "mediaTimeMs": time, "rate": rate
            }}]
        });
        if let Some(generation) = generation {
            body["playbackGeneration"] = serde_json::json!(generation);
        }
        post_json("/v2/capture/playback-state", body)
    };
    let delayed = batch(Some(first_gen), 500, 1000, 1.0);
    let (_, second) = send(&env, start()).await;
    let new_gen = second["playbackGeneration"].as_str().unwrap();
    assert_eq!(second["captureId"], capture_id);
    assert_ne!(new_gen, first_gen);

    for request in [delayed, batch(None, 501, 2000, 1.0)] {
        let (status, reply) = send(&env, request).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            reply,
            serde_json::json!({
                "ok": false, "staleGeneration": true, "staleSeq": false
            })
        );
    }
    let (status, reply) =
        send(&env, batch(Some(new_gen), 1, 12000, 1.25)).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["lastSeq"], 1);

    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let raw = std::fs::read_to_string(
        manager.root().join(capture_id).join("manifest.json"),
    )
    .unwrap();
    let manifest: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(manifest["playbackGeneration"], new_gen);
    let segments = manifest["segments"].as_array().unwrap();
    assert_eq!(segments.len(), 1, "{manifest}");
    assert_eq!(segments[0]["mediaTimeMs"], 12000, "{manifest}");
    assert_eq!(segments[0]["rate"], 1.25, "{manifest}");
    let (_, legacy) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "cap-playback-generation", "audio": true
            }),
        ),
    )
    .await;
    assert!(legacy.get("playbackGeneration").is_none());
    let (_, stale) = send(&env, batch(Some(new_gen), 1000, 0, 1.0)).await;
    assert_eq!(stale["staleGeneration"], true);
    let (_, untagged) = send(&env, batch(None, 2, 15000, 1.0)).await;
    assert_eq!(untagged["ok"], true);
    assert_eq!(untagged["lastSeq"], 2);
    env.state.audio_engine.stop(capture_id);
}

#[tokio::test]
async fn capture_stale_finish_and_subtitles_cannot_mutate_new_generation() {
    let env = capture_test_env();
    let id = "cap-finish-generation";
    let start = |tagged| {
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": id, "audio": true,
                "requirePlaybackGeneration": tagged
            }),
        )
    };
    let request = |route, generation: Option<&str>, text| {
        let mut body = serde_json::json!({ "captureId": id, "format": "srt",
            "content": format!("1\n00:00:01,000 --> 00:00:02,000\n{text}\n")
        });
        if let Some(generation) = generation {
            body["playbackGeneration"] = serde_json::json!(generation);
        }
        post_json(route, body)
    };
    let finish = "/v2/capture/finish";
    let subtitles = "/v2/capture/subtitles";
    let (_, first) = send(&env, start(true)).await;
    let (_, second) = send(&env, start(true)).await;
    let old = first["playbackGeneration"].as_str().unwrap();
    let current = second["playbackGeneration"].as_str().unwrap();
    assert_ne!(old, current);
    assert_eq!(
        send(&env, request(subtitles, Some(current), "current"))
            .await
            .0,
        StatusCode::OK
    );
    for stale in [Some(old), None] {
        for route in [finish, subtitles] {
            assert_eq!(
                send(&env, request(route, stale, "stale")).await.0,
                StatusCode::CONFLICT
            );
        }
    }
    assert!(env.state.audio_engine.status(id).0);
    let (status, reply) = send(&env, request(finish, Some(current), "")).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["transcriptOnly"], true);
    let transcript = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join(id)
        .join("subtitles.srt");
    assert!(std::fs::read_to_string(transcript)
        .unwrap()
        .contains("current"));

    let (_, legacy) = send(&env, start(false)).await;
    assert!(legacy.get("playbackGeneration").is_none());
    for route in [finish, subtitles] {
        assert_eq!(
            send(&env, request(route, Some(current), "stale")).await.0,
            StatusCode::CONFLICT
        );
    }
    assert_eq!(
        send(&env, request(subtitles, None, "legacy")).await.0,
        StatusCode::OK
    );
    assert_eq!(
        send(&env, request(finish, None, "")).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn playback_state_is_a_noop_when_audio_is_off() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-playback-off",
                 "audio": false }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id,
                "seq": 1,
                "ops": [{"op": "segment-start",
                     "segment": {"segmentId": "s0",
                     "mediaTimeMs": 0,
                     "rate": 1.0}}]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);
    assert_eq!(body["audio"], "off");

    // No phantom segments were registered.
    let manifest_path =
        capture::CaptureManager::global(&env.state.config.library_dir)
            .root()
            .join(&capture_id)
            .join("manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&manifest_path).unwrap())
            .unwrap();
    assert_eq!(manifest["segments"].as_array().unwrap().len(), 0);
}
