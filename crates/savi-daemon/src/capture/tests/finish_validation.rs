use super::*;

/// Announced-but-lost is a different failure from never-recorded, and
/// finish must say which: `NoSegments` (audio was off) finishes
/// transcript-only quietly; `AllSegmentsLost` carries the counts so the
/// route can warn the user that the audio they recorded is gone.
#[test]
fn finish_distinguishes_all_segments_lost_from_no_segments() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("sess");
    std::fs::create_dir_all(&dir).unwrap();
    let subs = Some((
        "1\n00:00:00,000 --> 00:00:01,000\nhi\n".to_string(),
        "srt".to_string(),
    ));

    // No segments at all → NoSegments, as before.
    let empty = CaptureSession {
        capture_id: "cap-empty".into(),
        sync_owner: None,
        episode_id: "ep".into(),
        show: None,
        show_id: None,
        title: None,
        lang: Some("ja".into()),
        dir: dir.clone(),
        segments: vec![],
        subtitles: subs.clone(),
        segment_generation: 0,
        playback_generation: None,
        audio: None,
        browser: None,
    };
    assert!(matches!(
        finish_session(empty, tmp.path()),
        Err(CaptureError::NoSegments)
    ));

    // Three announced, each lost a DIFFERENT way, because the three mean
    // different things to whoever reads the warning: missing = announced
    // and never written, empty = the tap delivered no audio into a
    // reserved file, unreadable = there are bytes and they are not a wav.
    // Only the last is a damaged recording; conflating the middle one with
    // it is what sent a real investigation into the wav writer.
    let silent = dir.join("g0-s1.wav");
    std::fs::write(&silent, b"").unwrap();
    let unreadable = dir.join("g0-s2.wav");
    // Bigger than a header, and not a wav: genuinely undecodable.
    std::fs::write(&unreadable, vec![0xABu8; 512]).unwrap();
    let lost = CaptureSession {
        capture_id: "cap-lost".into(),
        sync_owner: None,
        episode_id: "ep".into(),
        show: None,
        show_id: None,
        title: None,
        lang: Some("ja".into()),
        dir: dir.clone(),
        segments: vec![
            SegmentMeta {
                segment_id: "g0-s0".into(),
                media_time_ms: 0,
                rate: 1.0,
                path: dir.join("g0-s0.wav"),
                bytes: 0,
            },
            SegmentMeta {
                segment_id: "g0-s1".into(),
                media_time_ms: 5_000,
                rate: 1.0,
                path: silent,
                bytes: 0,
            },
            SegmentMeta {
                segment_id: "g0-s2".into(),
                media_time_ms: 10_000,
                rate: 1.0,
                path: unreadable,
                bytes: 0,
            },
        ],
        subtitles: subs,
        segment_generation: 0,
        playback_generation: None,
        audio: None,
        browser: None,
    };
    match finish_session(lost, tmp.path()) {
        Err(CaptureError::AllSegmentsLost {
            announced,
            missing,
            unreadable,
            silent,
        }) => {
            assert_eq!(
                (announced, missing, unreadable, silent),
                (3, 1, 1, 1),
                "each loss counted as the kind it actually is",
            );
        }
        Err(other) => panic!("expected AllSegmentsLost, got {other:?}"),
        Ok(_) => panic!("expected AllSegmentsLost, got a stitched episode"),
    }
}

#[test]
fn finish_requires_subtitles_and_segments() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    let id = mgr
        .start("ep1".into(), None, None, None, None, None, None)
        .unwrap();
    mgr.append_chunk(&id, "s", 0, 1.0, b"x").unwrap();
    let session = mgr.take(&id).unwrap();
    assert!(matches!(
        finish_session(session, tmp.path()),
        Err(CaptureError::NoSubtitles)
    ));
}
