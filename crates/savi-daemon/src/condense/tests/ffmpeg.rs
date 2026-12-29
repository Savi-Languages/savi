use super::*;

/// The founder's episode, in miniature: a capture that RECORDED the whole
/// timeline but only had sound for part of it.
///
/// The take claims full coverage (it is derived from recorded duration,
/// not from signal), so before this fix every line survived and the
/// deliverable promised audio it did not have — 469 lines, 229 of them
/// silent, and an episode that was half zeros.
#[test]
fn lines_over_recorded_silence_are_dropped() {
    if !tool_on_path("ffmpeg") {
        eprintln!(
            "skipping lines_over_recorded_silence_are_dropped: no ffmpeg"
        );
        return;
    }
    let dir = test_scratch_dir("silentcov");
    // 20s master: tone for 0-6s, digital silence 6-14s, tone 14-20s.
    let master = dir.join("master.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args([
            "-hide_banner",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono:d=8",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=6",
            "-filter_complex",
            "[0:a][1:a][2:a]concat=n=3:v=0:a=1[out]",
            "-map",
            "[out]",
        ])
        .arg(&master)
        .output()
        .unwrap();
    assert!(
        ok.status.success(),
        "{}",
        String::from_utf8_lossy(&ok.stderr)
    );

    let srt = dir.join("ep.srt");
    fs::write(
        &srt,
        "1\n00:00:01,000 --> 00:00:03,000\nCon audio.\n\n\
         2\n00:00:08,000 --> 00:00:11,000\nSin audio.\n\n\
         3\n00:00:16,000 --> 00:00:18,000\nCon audio otra vez.\n",
    )
    .unwrap();

    // The take claims it covers everything — which is what the recorder
    // reports, silence included.
    let out =
        condense(&srt, &master, &dir, "ep", Some(&[(0, 20_000)])).unwrap();
    let sidecar: crate::condense::Sidecar = serde_json::from_str(
        &fs::read_to_string(dir.join("ep.sidecar.json")).unwrap(),
    )
    .unwrap();
    let texts: Vec<&str> =
        sidecar.lines.iter().map(|l| l.text.as_str()).collect();

    assert_eq!(
        texts,
        vec!["Con audio.", "Con audio otra vez."],
        "the silent line must not survive"
    );
    assert_eq!(out.total_lines, 2);
}

#[test]
fn end_to_end_condense_with_ffmpeg() {
    if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
        eprintln!(
            "skipping end_to_end_condense_with_ffmpeg: ffmpeg/ffprobe \
             not on PATH"
        );
        return;
    }
    let dir = test_scratch_dir("e2e");
    let tone = gen_tone(&dir, 10);
    let srt_path = dir.join("ep.srt");
    // Padded+merged: [750, 3750] + [6750, 8250] → kept 4500 ms.
    fs::write(
        &srt_path,
        "1\n00:00:01,000 --> 00:00:02,000\nHola mundo.\n\n\
         2\n00:00:02,500 --> 00:00:03,500\n¿Cómo estás?\n\n\
         3\n00:00:07,000 --> 00:00:08,000\nMuy bien.\n",
    )
    .unwrap();

    let out_dir = dir.join("out");
    // No coverage info (manual ingest) → the WHOLE file is the capture.
    // Dialogue-only condensing is a play-time choice now, so the
    // deliverable keeps every captured millisecond.
    let out = condense(&srt_path, &tone, &out_dir, "ep1", None).unwrap();

    assert_eq!(out.audio_path, out_dir.join("ep1.m4a"));
    assert_eq!(out.sidecar_path, out_dir.join("ep1.sidecar.json"));
    assert!(out.audio_path.is_file(), "deliverable m4a must exist");
    assert!(out.sidecar_path.is_file(), "sidecar json must exist");
    assert_eq!(out.total_lines, 3);
    assert!(
        (out.kept_duration_ms - 10_000).abs() <= 300,
        "full audio kept, got {} ms",
        out.kept_duration_ms
    );

    let source = out
        .source_duration_ms
        .expect("ffprobe present → source duration");
    assert!(
        (source - 10_000).abs() <= 300,
        "source duration was {source} ms"
    );

    let condensed =
        probe_duration_ms(&out.audio_path).expect("probe condensed output");
    assert!(
        (condensed - out.kept_duration_ms).abs() <= 300,
        "condensed duration {condensed} ms vs kept {} ms",
        out.kept_duration_ms
    );

    let sidecar: Sidecar =
        serde_json::from_str(&fs::read_to_string(&out.sidecar_path).unwrap())
            .unwrap();
    assert_eq!(sidecar.title.as_deref(), Some("ep1"));
    assert_eq!(sidecar.lines.len(), 3);
    let mut prev_start = -1;
    for line in &sidecar.lines {
        assert!(
            line.start_ms > prev_start,
            "line starts must be monotonic: {sidecar:?}"
        );
        assert!(
            line.start_ms >= 0 && line.start_ms < line.end_ms,
            "bad window: {line:?}"
        );
        assert!(
            line.end_ms <= out.kept_duration_ms,
            "line past kept audio: {line:?}"
        );
        prev_start = line.start_ms;
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn batched_condense_stitches_chunks_with_the_concat_demuxer() {
    if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
        eprintln!(
            "skipping \
             batched_condense_stitches_chunks_with_the_concat_demuxer: \
             ffmpeg/ffprobe not on PATH"
        );
        return;
    }
    let dir = test_scratch_dir("batched");
    let tone = gen_tone(&dir, 30);
    // 5 spans × 1500 ms with batch_size 2 → 3 batch files + demuxer pass.
    let spans: Vec<Span> = (0..5)
        .map(|i| Span {
            start_ms: i * 5000 + 1000,
            end_ms: i * 5000 + 2500,
        })
        .collect();

    let out = dir.join("batched.m4a");
    condense_audio_batched(&tone, &spans, &out, 2).unwrap();

    let condensed = probe_duration_ms(&out).expect("probe batched output");
    assert!(
        (condensed - 7500).abs() <= 300,
        "batched duration was {condensed} ms"
    );

    let _ = fs::remove_dir_all(&dir);
}
