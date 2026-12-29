use super::*;

#[test]
fn manager_session_lifecycle_appends_and_takes() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    let id = mgr
        .start(
            "ep1".into(),
            None,
            None,
            Some("T".into()),
            Some("ja".into()),
            None,
            None,
        )
        .unwrap();

    mgr.append_chunk(&id, "seg0", 0, 1.0, b"abc").unwrap();
    // appended: meta ignored
    mgr.append_chunk(&id, "seg0", 999, 9.0, b"def").unwrap();
    mgr.append_chunk(&id, "seg1", 60_000, 1.25, b"xyz").unwrap();
    mgr.set_subtitles(
        &id,
        "1\n00:00:00,000 --> 00:00:01,000\nhi\n".into(),
        "srt".into(),
    )
    .unwrap();

    let session = mgr.take(&id).unwrap();
    assert_eq!(session.segments.len(), 2);
    let seg0 = &session.segments[0];
    assert_eq!((seg0.media_time_ms, seg0.rate, seg0.bytes), (0, 1.0, 6));
    assert_eq!(std::fs::read(&seg0.path).unwrap(), b"abcdef");
    assert!(mgr.take(&id).is_err(), "take removes the session");
}

/// The manifest and the disk must agree from the moment a daemon-recorded
/// segment is announced. Before this, `begin_local_segment` wrote the
/// manifest entry but the file only appeared on the engine's first audio
/// chunk — so a daemon that died in between (or during tap warm-up) left a
/// manifest naming files that never existed. A restart's `reload` then
/// resurrected those ghosts, and finish tripped over each with ffmpeg exit
/// 254 (ENOENT): 419 times in one dogfood log; whole captures lost their
/// audio and finished transcript-only with nothing said.
#[test]
fn begin_local_segment_creates_the_file_so_a_restart_reloads_no_ghosts() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    let id = mgr
        .start(
            "ep-ghost".into(),
            None,
            None,
            None,
            Some("ja".into()),
            None,
            None,
        )
        .unwrap();

    // Announce two segments and write audio to NEITHER — the exact state a
    // daemon dying mid-capture leaves behind.
    let (_, p0) = mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
    let (_, p1) = mgr.begin_local_segment(&id, "s1", 5_000, 1.0).unwrap();
    assert!(
        p0.exists(),
        "s0 must exist on disk the moment it's in the manifest"
    );
    assert!(
        p1.exists(),
        "s1 must exist on disk the moment it's in the manifest"
    );
    assert_eq!(
        std::fs::metadata(&p0).unwrap().len(),
        0,
        "empty until the engine writes a header"
    );

    // Re-announcing must not truncate a segment that already holds audio.
    std::fs::write(&p0, b"RIFF....some audio").unwrap();
    let (_, again) = mgr.begin_local_segment(&id, "s0", 0, 1.0).unwrap();
    assert_eq!(again, p0);
    assert_eq!(
        std::fs::read(&p0).unwrap(),
        b"RIFF....some audio",
        "idempotent announce is not a truncate"
    );

    // "Restart": a fresh manager over the same root reloads the manifest —
    // and every file it names is really there.
    let mgr2 = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    mgr2.reload().unwrap();
    let session = mgr2.take(&id).unwrap();
    assert_eq!(session.segments.len(), 2);
    for seg in &session.segments {
        assert!(
            seg.path.exists(),
            "reloaded manifest names a ghost: {}",
            seg.path.display()
        );
    }
}
