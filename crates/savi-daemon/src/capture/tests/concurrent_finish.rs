use super::*;

#[test]
fn concurrent_same_show_finishes_do_not_deadlock_while_refreshing_names() {
    use std::sync::{mpsc, Arc, Barrier};

    if !ffmpeg_available() {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let library = tmp.path().join("library");
    std::fs::create_dir_all(&library).unwrap();
    let manager = Arc::new(CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    });

    // Seed both sibling records so each name refresh must visit the other
    // episode. The old implementation held its own episode lock while
    // doing that, so the two finishes acquired A->B and B->A forever.
    for (capture_id, show) in
        [("deadlock-a", "Show A"), ("deadlock-b", "Show B")]
    {
        crate::episode_store::EpisodeStore::open_or_create(
            &library,
            capture_id,
            capture_id,
            Some(show.into()),
            Some("shared-show".into()),
            Some(capture_id.into()),
            Some("ja".into()),
            "srt",
        )
        .unwrap();
    }

    let tone = tmp.path().join("tone.wav");
    let generated = crate::proc::tool("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1:sample_rate=48000",
            "-y",
        ])
        .arg(&tone)
        .output()
        .unwrap();
    assert!(generated.status.success());

    let barrier = Arc::new(Barrier::new(2));
    let (done_tx, done_rx) = mpsc::channel();
    for (capture_id, show) in
        [("deadlock-a", "Show A"), ("deadlock-b", "Show B")]
    {
        let dir = manager.root().join(capture_id);
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("segment.wav");
        std::fs::copy(&tone, &input).unwrap();
        let session = CaptureSession {
            capture_id: capture_id.into(),
            sync_owner: None,
            episode_id: capture_id.into(),
            show: Some(show.into()),
            show_id: Some("shared-show".into()),
            title: Some(capture_id.into()),
            lang: Some("ja".into()),
            dir,
            segments: vec![SegmentMeta {
                segment_id: "segment".into(),
                media_time_ms: 0,
                rate: 1.0,
                path: input,
                bytes: 0,
            }],
            subtitles: Some((
                "1\n00:00:00,000 --> 00:00:00,800\nhello\n".into(),
                "srt".into(),
            )),
            audio: None,
            browser: None,
            segment_generation: 0,
            playback_generation: None,
        };
        let library = library.clone();
        let barrier = Arc::clone(&barrier);
        let done_tx = done_tx.clone();
        std::thread::spawn(move || {
            barrier.wait();
            done_tx
                .send(finish_session_serialized(session, &library).is_ok())
                .unwrap();
        });
    }
    drop(done_tx);

    for _ in 0..2 {
        assert_eq!(
            done_rx.recv_timeout(std::time::Duration::from_secs(20)),
            Ok(true),
            "same-show finishes deadlocked while refreshing sibling \
                 metadata",
        );
    }
}

#[test]
fn finish_failure_message_keeps_diagnostics_out_of_ui() {
    let error = CaptureError::Ffmpeg {
        status: 234,
        stderr: "sensitive/path Queue input is backward in time\n".repeat(1000),
    };
    let message = finish_failure_message(&error);
    assert!(message.len() < 450);
    assert!(!message.contains("sensitive/path"));
    assert!(!message.contains("234"));
    assert!(message.contains("finish-failed.txt"));
    let tmp = tempfile::tempdir().unwrap();
    write_finish_failure(tmp.path(), 0, &error.to_string());
    let log =
        std::fs::read_to_string(tmp.path().join(FINISH_FAILED_MARKER)).unwrap();
    assert!(log.contains("Queue input is backward in time"));
}
