use super::fixtures::{
    capture_test_env, capture_test_env_with_factory, ffmpeg_available, get,
    post_json, send, TOKEN,
};
use super::*;

#[tokio::test]
async fn capture_session_through_routes_produces_an_episode() {
    if !ffmpeg_available() {
        eprintln!("skipping capture route test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    let work = tempfile::tempdir().unwrap();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": "netflix:cap-route-ep",
                "show": "Demo Show",
                "showId": "netflix:99001122",
                "title": "Captured",
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    // captureId is the deterministic safe() key of the episodeId.
    assert_eq!(capture_id, "netflix_cap-route-ep");

    // One 4s tone segment at media time 0, posted as two chunks.
    let wav = work.path().join("seg.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-y"])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    let bytes = std::fs::read(&wav).unwrap();
    let (a, b) = bytes.split_at(bytes.len() / 2);
    for part in [a, b] {
        let req = Request::builder()
            .method("POST")
            .uri(format!(
                "/v2/capture/chunk?captureId={capture_id}\
                 &segmentId=s0&mediaTimeMs=0&rate=1"
            ))
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .header(header::CONTENT_TYPE, "audio/wav")
            .body(Body::from(part.to_vec()))
            .unwrap();
        let (status, _) = send(&env, req).await;
        assert_eq!(status, StatusCode::OK);
    }

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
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
    assert_eq!(status, StatusCode::OK, "finish body: {body}");
    assert_eq!(body["segmentsStitched"], 1);
    assert_eq!(body["totalLines"], 1);
    // finish reports the relative library id `<show>/<episode>` (sanitized).
    assert_eq!(body["episodeId"], "Demo Show/Captured");

    // The captured episode is a first-class library citizen under its show
    // folder (not a flat root file), carrying the VERBATIM show name.
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let captured = listing["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "Demo Show/Captured")
        .unwrap_or_else(|| panic!("episode missing from listing: {listing}"));
    assert_eq!(captured["show"], "Demo Show");
    assert_eq!(
        captured["showId"], "netflix:99001122",
        "stable grouping id survives the pipeline"
    );

    // Finishing twice is a clean 404, not a panic.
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
async fn capture_start_focuses_the_hub_and_finish_unfocuses() {
    use crate::tap::hub::{HubCaptureSource, ProcessHandle, TapHub};
    use crate::tap::{AudioChunk, CaptureSource};

    // A hub whose "system" has one Chrome process backed by a chunk source.
    struct FakeTap;
    impl CaptureSource for FakeTap {
        fn name(&self) -> &'static str {
            "fake"
        }
        fn start(&mut self) -> Result<(), crate::tap::CaptureError> {
            Ok(())
        }
        fn stop(&mut self) {}
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            None
        }
    }
    let hub = TapHub::new(
        Box::new(|_| Ok(Box::new(FakeTap))),
        Box::new(|| {
            vec![ProcessHandle {
                id: 7,
                bundle_id: "com.google.Chrome.helper".into(),
                owner: crate::tap::ProcessOwner::Other,
            }]
        }),
    );

    let factory_hub = hub.clone();
    let env = capture_test_env_with_factory(Box::new(move |hint| {
        Box::new(HubCaptureSource::new(
            factory_hub.clone(),
            crate::tap::browser_prefixes(hint),
        ))
    }));

    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-hub-focus", "audio": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["audio"]["state"], "recording", "body: {body}");
    assert!(
        hub.is_focused(),
        "capture start must focus the hub synchronously"
    );
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
                "format": "srt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // No audio arrived (fake tap yields nothing) → transcript-only finish.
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

    // The engine's stop drops the focus handle on its own thread; give it a
    // beat.
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(5);
    while hub.is_focused() {
        assert!(
            std::time::Instant::now() < deadline,
            "hub must unfocus after finish"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    hub.shutdown();
}

/// A session that ANNOUNCED audio segments and then lost every one must not
/// finish as if recording had been off. It still keeps the transcript
/// (`transcriptOnly: true` — the subtitles are real and useful), but the
/// response names the loss (`audioLost`) and the warning channel fires, so
/// the extension console and analytics both see it. Before this, a daemon
/// restart mid-capture routinely produced exactly this — segments in the
/// manifest, files never written — and the only trace was ffmpeg lines in a
/// log nobody was reading.
#[tokio::test]
async fn finish_names_lost_audio_instead_of_finishing_quietly() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-lost-audio", "audio": true }),
        ),
    )
    .await;
    let capture_id = body["captureId"].as_str().unwrap().to_string();
    assert_eq!(body["audio"]["state"], "recording");

    // Announce a segment (the fake tap writes no audio, so the placeholder
    // stays empty), then delete its file behind the daemon's back — the state
    // a crashed previous process leaves for a restarted one to resume.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/playback-state",
            serde_json::json!({
                "captureId": capture_id, "seq": 1,
                "ops": [
                    {"op": "segment-start",
                         "segment": {"segmentId": "s0",
                         "mediaTimeMs": 0,
                         "rate": 1.0}},
                    {"op": "segment-end"}
                ]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let wav = capture::CaptureManager::global(&env.state.config.library_dir)
        .root()
        .join(&capture_id)
        .join("s0.wav");
    assert!(wav.exists(), "precondition: announce created the file");
    std::fs::remove_file(&wav).unwrap();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id,
                "content": "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n",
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
    // The transcript is kept...
    assert_eq!(body["transcriptOnly"], true, "body: {body}");
    assert_eq!(body["totalLines"], 1);
    // ...and the loss is NAMED, with the counts.
    let lost = body["audioLost"]
        .as_str()
        .unwrap_or_else(|| panic!("audioLost missing: {body}"));
    assert!(lost.contains("recorded 1 audio segment"), "{lost}");
    assert!(lost.contains("1 missing on disk"), "{lost}");
    assert!(lost.contains("Audio for this session is lost"), "{lost}");
}

/// The quiet counterpart: audio was simply never on — no segments announced —
/// so a transcript-only finish is the expected outcome and says nothing about
/// loss. Guards against the fix above turning every audio-less finish loud.
#[tokio::test]
async fn finish_with_audio_off_stays_quiet() {
    let env = capture_test_env();
    let (_, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "cap-audio-off", "audio": false }),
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
    assert!(
        body["audioLost"].is_null(),
        "audio was never on — nothing was lost: {body}"
    );
}
