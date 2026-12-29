use super::*;

#[test]
fn finish_partial_capture_keeps_only_lines_with_captured_audio() {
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

    // Partial watch: two 3s segments with a LONG media gap between them —
    // audio at media 0..3000ms and 60000..63000ms, nothing in between. The
    // stitched timeline still runs to ~63s (segment B is delayed to 60s),
    // so the un-captured 30-32s line sits in real source time but over
    // silence: only the covered-range filter can drop it (EOF clamping
    // can't — it's well within the 63s stitched audio).
    let id = mgr
        .start(
            "partial".into(),
            Some("Show".into()),
            None,
            Some("Partial".into()),
            Some("es".into()),
            None,
            None,
        )
        .unwrap();
    for (name, freq, at) in [("a", 440, 0i64), ("b", 660, 60_000i64)] {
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
    // Three lines: one in segment A's window, one in the un-captured gap,
    // one in segment B's window.
    mgr.set_subtitles(
        &id,
        "1\n00:00:00,500 --> 00:00:02,000\nhola\n\n\
         2\n00:00:30,000 --> 00:00:32,000\nnadie escucha esto\n\n\
         3\n00:01:00,500 --> 00:01:02,000\nadios\n"
            .into(),
        "srt".into(),
    )
    .unwrap();

    let session = mgr.take(&id).unwrap();
    let out = finish_session(session, &library).unwrap();

    // Only the two captured lines survive; the gap line (30-32s) is gone.
    assert_eq!(out.condense.total_lines, 2, "gap line must be filtered out");
    let show_dir = library.join("Show");
    let sidecar: crate::condense::Sidecar = serde_json::from_str(
        &std::fs::read_to_string(show_dir.join("Partial.sidecar.json"))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        sidecar.lines.len(),
        2,
        "sidecar carries only the covered lines"
    );
    let texts: Vec<&str> =
        sidecar.lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, vec!["hola", "adios"]);
    assert!(
        !texts.contains(&"nadie escucha esto"),
        "the un-captured gap line must not appear in the condensed sidecar"
    );
}

#[test]
fn measure_audio_ms_reads_real_webm_duration() {
    if !ffmpeg_available() {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("tone.webm");
    crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-y"])
        .arg(&f)
        .output()
        .unwrap();
    let ms = measure_audio_ms(&f).unwrap();
    assert!((2900..=3100).contains(&ms), "expected ~3000ms, got {ms}");
}

#[test]
fn first_listen_wins_over_a_later_silent_replay() {
    if !ffmpeg_available() {
        eprintln!("skipping: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    // A: 6s of 440Hz at media 0 (the first listen). B: 2s of SILENCE at
    // media 2000, recorded later (a study replay). First-listen-wins keeps
    // A's tone across 2000..4000; the later silent take is dropped (the old
    // last-take-wins behavior would have blanked that region).
    let a = tmp.path().join("A.webm");
    crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-y"])
        .arg(&a)
        .output()
        .unwrap();
    let b = tmp.path().join("B.webm");
    crate::proc::tool("ffmpeg")
        .args([
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=stereo",
            "-t",
            "2",
            "-y",
        ])
        .arg(&b)
        .output()
        .unwrap();

    let segs = vec![
        TimedSegment {
            meta: SegmentMeta {
                segment_id: "A".into(),
                media_time_ms: 0,
                rate: 1.0,
                path: a,
                bytes: 0,
            },
            audio_ms: 6000,
        },
        TimedSegment {
            meta: SegmentMeta {
                segment_id: "B".into(),
                media_time_ms: 2000,
                rate: 1.0,
                path: b,
                bytes: 0,
            },
            audio_ms: 2000,
        },
    ];
    let plan = plan_stitch(&segs).unwrap();
    let out = tmp.path().join("stitched.wav");
    stitch_to_wav(&plan, &out).unwrap();

    let tone = mean_volume_db(&out, 0.2, 1.8).expect("tone region volume");
    let overlap =
        mean_volume_db(&out, 2.2, 3.8).expect("overlap region volume");
    assert!(tone > -30.0, "tone region should be loud, got {tone} dB");
    assert!(
        overlap > -30.0,
        "overlap should KEEP the first take's tone, got {overlap} dB"
    );
    // One take across both regions → levels ~equal, proving no doubling and
    // that the later silent replay didn't blank the first listen.
    assert!(
        (tone - overlap).abs() < 6.0,
        "overlap should match tone: {tone} vs {overlap}"
    );
}

// ── safe() / sanitize() key derivation ──────────────────────────────────
