use super::fixtures::{post_json, send, TestEnv};
use super::*;

/// Records the analytics events a test provokes.
pub(super) fn event_recorder(
    env: &TestEnv,
) -> Arc<Mutex<Vec<crate::CaptureEvent>>> {
    let seen: Arc<Mutex<Vec<crate::CaptureEvent>>> =
        Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    env.state
        .set_event_sink(Arc::new(move |e| sink.lock().unwrap().push(e)));
    seen
}

pub(super) fn codes(events: &[crate::CaptureEvent]) -> Vec<String> {
    events.iter().map(|e| e.code.clone()).collect()
}

/// Start a capture that ASKS for audio, returning its captureId.
pub(super) async fn start_capture_expecting_audio(
    env: &TestEnv,
    episode_id: &str,
) -> String {
    let (status, body) = send(
        env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": episode_id,
                 "title": episode_id,
                 "audio": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    body["captureId"].as_str().unwrap().to_string()
}

pub(super) async fn send_subtitles(env: &TestEnv, capture_id: &str) {
    let (status, _) = send(
        env,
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
}

/// A tap that always declines, for the "asked for audio, got none" tests.
pub(super) fn dead_tap_factory() -> crate::TapFactory {
    Box::new(|_| {
        struct Dead;
        impl crate::tap::CaptureSource for Dead {
            fn name(&self) -> &'static str {
                "dead"
            }
            fn start(&mut self) -> Result<(), crate::tap::CaptureError> {
                Err(crate::tap::CaptureError::Unavailable(
                    "permission denied".into(),
                ))
            }
            fn stop(&mut self) {}
            fn poll_chunk(&mut self) -> Option<crate::tap::AudioChunk> {
                None
            }
        }
        Box::new(Dead)
    })
}

pub(super) async fn wait_for_capture_audio(path: &std::path::Path) {
    use std::time::Duration;

    tokio::time::timeout(Duration::from_secs(5), async {
        while !path
            .metadata()
            .is_ok_and(|meta| meta.len() > capture_audio::WAV_HEADER_BYTES)
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("capture did not write audio");
}
