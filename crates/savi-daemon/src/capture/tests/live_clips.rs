use super::*;

#[test]
fn clips_a_line_from_the_live_capture_buffer() {
    if !ffmpeg_available() {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };
    // A 3s tone "segment" recorded from media 0, with a cue at 500-2000ms
    // sitting inside it — exactly the mid-recording mine case.
    let id = mgr
        .start(
            "cap-live".into(),
            Some("Show".into()),
            None,
            Some("Ep".into()),
            Some("ja".into()),
            None,
            None,
        )
        .unwrap();
    let wav = tmp.path().join("a.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-y"])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    mgr.append_chunk(&id, "a", 0, 1.0, &std::fs::read(&wav).unwrap())
        .unwrap();
    mgr.set_subtitles(
        &id,
        "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n".into(),
        "srt".into(),
    )
    .unwrap();

    // The line is NOT in any finished deliverable (none exists) — clip it
    // straight from the live buffer by its cue window.
    let out = tmp.path().join("clip.m4a");
    clip_line_from_live_capture(tmp.path(), &id, "hola mundo", &out)
        .expect("live clip");
    assert!(out.exists(), "clip written");
    let ms = measure_audio_ms(&out).unwrap();
    assert!((1000..=2200).contains(&ms), "clip ~1.5s, got {ms}ms");
}

#[test]
fn live_clip_errors_without_a_capture_or_matching_line() {
    let tmp = tempfile::tempdir().unwrap();
    let out = tmp.path().join("x.m4a");
    // No `.capture/<id>` at all → Err (no live capture for this episode).
    assert!(clip_line_from_live_capture(
        tmp.path(),
        "missing",
        "whatever",
        &out
    )
    .is_err());
    assert!(!out.exists());
}
