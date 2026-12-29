use super::*;

#[test]
fn stitch_slow_playback_and_replays_have_valid_timestamps() {
    if !ffmpeg_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let input = tmp.path().join("tone.wav");
    let generated = crate::proc::tool("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4:sample_rate=48000",
            "-y",
        ])
        .arg(&input)
        .output()
        .unwrap();
    assert!(generated.status.success());
    for rate in [0.5, 0.75, 1.0, 1.25, 1.5, 2.0] {
        let make = |id: &str, at| TimedSegment {
            meta: SegmentMeta {
                segment_id: id.into(),
                media_time_ms: at,
                rate,
                path: input.clone(),
                bytes: 0,
            },
            audio_ms: 4000,
        };
        // Late episode start, overlapping replay, then a separate segment.
        let steps = plan_stitch(&[
            make("first", 1_400_000),
            make("replay", 1_400_500),
            make("next", 1_410_000),
        ])
        .unwrap();
        let out = tmp.path().join(format!("{rate}.m4a"));
        stitch_to_wav(&steps, &out).unwrap();
        let actual = measure_audio_ms(&out).unwrap();
        let expected = 1_410_000 + (4000.0 * rate) as i64;
        assert!(
            (actual - expected).abs() < 150,
            "rate {rate}: duration {actual}, expected {expected}"
        );
        assert!(mean_volume_db(&out, 0.0, 1.0).unwrap() < -80.0);
        assert!(mean_volume_db(&out, 1400.2, 1400.6).unwrap() > -40.0);
        assert!(mean_volume_db(&out, 1410.2, 1410.6).unwrap() > -40.0);
    }
}

#[test]
fn finish_stitches_segments_at_media_time_and_condenses() {
    if !ffmpeg_available() {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let library = tmp.path().join("library");
    std::fs::create_dir_all(&library).unwrap();
    let mgr = CaptureManager {
        sessions: Mutex::new(HashMap::new()),
        activity: Mutex::new(HashMap::new()),
        root: tmp.path().join(".capture"),
    };

    // Two 3s tone "segments": seg A at media 0ms, seg B at media 6000ms
    // (a 3s gap, as if the user paused). Subtitles span both segments.
    let id = mgr
        .start(
            "cap-ep".into(),
            Some("My Show".into()),
            None,
            Some("Captured".into()),
            Some("ja".into()),
            None,
            None,
        )
        .unwrap();
    for (name, freq, at) in [("a", 440, 0i64), ("b", 660, 6000i64)] {
        let wav = tmp.path().join(format!("{name}.wav"));
        let ok = crate::proc::tool("ffmpeg")
            .args([
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency={freq}:duration=3"),
                "-y",
            ])
            .arg(&wav)
            .output()
            .unwrap();
        assert!(ok.status.success());
        mgr.append_chunk(&id, name, at, 1.0, &std::fs::read(&wav).unwrap())
            .unwrap();
    }
    mgr.set_subtitles(
        &id,
        "1\n00:00:00,500 --> 00:00:02,000\nhola mundo\n\n2\n00:00:06,500 \
             --> 00:00:08,000\nadios amigo\n"
            .into(),
        "srt".into(),
    )
    .unwrap();

    let session = mgr.take(&id).unwrap();
    let out = finish_session(session, &library).unwrap();
    assert_eq!(out.segments_stitched, 2);
    assert_eq!(out.condense.total_lines, 2);

    // Per-show layout: <library>/<safeShow>/<safeEpisode>.m4a, NOT a flat
    // <episodeId>.m4a at the library root.
    assert_eq!(out.library_id, "My Show/Captured");
    let show_dir = library.join("My Show");
    assert!(
        show_dir.join("Captured.m4a").exists(),
        "expected per-show m4a"
    );
    assert!(
        !library.join("cap-ep.m4a").exists(),
        "flat path must NOT exist"
    );
    assert!(
        !library.join("Captured.m4a").exists(),
        "episode must live under the show dir"
    );

    // Sidecar metadata patched; both lines survived the stitch+condense
    // (line 2 lives entirely inside segment B's media-time placement —
    // if wall-clock concatenation had been used it would sit in silence).
    let sidecar: crate::condense::Sidecar = serde_json::from_str(
        &std::fs::read_to_string(show_dir.join("Captured.sidecar.json"))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(sidecar.title.as_deref(), Some("Captured"));
    assert_eq!(sidecar.lang.as_deref(), Some("ja"));
    assert_eq!(sidecar.lines.len(), 2);
}
