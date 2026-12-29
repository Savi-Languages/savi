use super::*;

#[test]
fn reconstruct_media_true_places_condensed_spans_back_at_source_time() {
    if !ffmpeg_available() {
        eprintln!("skipping reconstruct_media_true: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    // A 4 s condensed file standing in for a synced deliverable; its
    // sidecar says the first 2 s came from source 10–12 s and the second
    // 2 s from source 30–32 s.
    let condensed = tone(tmp.path(), "condensed.m4a", 440, 4);
    let sidecar = Sidecar {
        title: None,
        source: None,
        lang: None,
        show: None,
        show_id: None,
        caption_trust: None,
        spans: vec![
            condense::SidecarSpan {
                source_start_ms: 10_000,
                source_end_ms: 12_000,
                condensed_start_ms: 0,
            },
            condense::SidecarSpan {
                source_start_ms: 30_000,
                source_end_ms: 32_000,
                condensed_start_ms: 2_000,
            },
        ],
        lines: vec![],
    };

    let out = tmp.path().join("reconstructed.m4a");
    let covered = reconstruct_media_true(&sidecar, &condensed, &out).unwrap();
    assert_eq!(covered, vec![(10_000, 12_000), (30_000, 32_000)]);

    // Media-true: the file must reach out to ~32 s (the furthest source
    // range), not the 4 s of condensed audio it was cut from.
    let ms = crate::capture::measure_audio_ms(&out).unwrap();
    assert!(
        (31_500..=32_800).contains(&ms),
        "expected ~32s of media-true audio, got {ms}ms"
    );
}

#[test]
fn reconstruct_media_true_rejects_an_empty_span_map() {
    let tmp = tempfile::tempdir().unwrap();
    let sidecar = Sidecar {
        title: None,
        source: None,
        lang: None,
        show: None,
        show_id: None,
        caption_trust: None,
        spans: vec![],
        lines: vec![],
    };
    let out = tmp.path().join("out.m4a");
    assert!(reconstruct_media_true(&sidecar, &out, &out).is_err());
}

#[test]
fn rewatch_fills_silence_claimed_by_an_older_take() {
    if !ffmpeg_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path().join("library");
    let first = tmp.path().join("first.m4a");
    let raw = tone(tmp.path(), "raw.m4a", 440, 3);
    let result = crate::proc::tool("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-y", "-i"])
        .arg(raw)
        .args(["-af", "apad=pad_dur=3", "-c:a", "aac"])
        .arg(&first)
        .output()
        .unwrap();
    assert!(result.status.success());
    let rewatch = tone(tmp.path(), "rewatch.m4a", 660, 6);
    let mut store = EpisodeStore::open_or_create(
        &lib,
        "ep",
        "ep",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        Some("es".into()),
        "srt",
    )
    .unwrap();
    store
        .write_subtitles(
            &format!(
                "{}{}",
                line(1, "00", "02", "uno"),
                line(2, "04", "05", "dos")
            ),
            "srt",
        )
        .unwrap();
    store.add_take(&first, vec![(0, 6000)], 1).unwrap();
    assert_eq!(rebuild_deliverable(&store, &lib).unwrap().total_lines, 1);
    store.add_take(&rewatch, vec![(0, 6000)], 2).unwrap();
    assert_eq!(
        rebuild_deliverable(&store, &lib).unwrap().total_lines,
        2,
        "first-take priority must not hide later audio behind recorded \
             silence"
    );
}

#[test]
fn rebuild_merges_two_takes_and_reorder_changes_the_winner() {
    if !ffmpeg_available() {
        eprintln!("skipping rebuild_merges_two_takes: ffmpeg not on PATH");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let lib = tmp.path().join("library");
    std::fs::create_dir_all(&lib).unwrap();

    // Take 1 (media-true): tone at 0..3s, silence to 6s (covers 0..3s).
    // Take 2 (media-true): silence 0..3s, tone at 3..6s (covers 3..6s).
    // Together they should yield dialogue at lines in 0..3 and 3..6.
    let take1 = tone(tmp.path(), "t1.m4a", 440, 3); // 0..3s of audio
                                                    // Build a 0..6 file
                                                    // with tone only in
                                                    // 3..6 for take 2 by
                                                    // delaying.
    let take2 = {
        let raw = tone(tmp.path(), "t2raw.m4a", 660, 3);
        let out = tmp.path().join("t2.m4a");
        let ok = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-y", "-i"])
            .arg(&raw)
            .args(["-af", "adelay=3000:all=1", "-c:a", "aac"])
            .arg(&out)
            .output()
            .unwrap();
        assert!(ok.status.success());
        out
    };

    let mut store = EpisodeStore::open_or_create(
        &lib,
        "ep",
        "ep",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        Some("es".into()),
        "srt",
    )
    .unwrap();
    // Two lines, one in each take's window.
    store
        .write_subtitles(
            &format!(
                "{}{}",
                line(1, "00", "02", "uno"),
                line(2, "04", "05", "dos")
            ),
            "srt",
        )
        .unwrap();
    store.add_take(&take1, vec![(0, 3000)], 1).unwrap();
    store.add_take(&take2, vec![(3000, 6000)], 2).unwrap();

    let out = rebuild_deliverable(&store, &lib).unwrap();
    assert_eq!(out.total_lines, 2, "both takes' lines survive the merge");
    let show_dir = lib.join("Show");
    assert!(show_dir.join("Ep.m4a").exists());
    let sidecar: Sidecar = serde_json::from_str(
        &std::fs::read_to_string(show_dir.join("Ep.sidecar.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(sidecar.lang.as_deref(), Some("es"));
    assert_eq!(sidecar.lines.len(), 2);

    // Disable take 2 → only the first line remains.
    store.set_enabled("take-0002", false).unwrap();
    let out = rebuild_deliverable(&store, &lib).unwrap();
    assert_eq!(out.total_lines, 1, "disabling a take drops its lines");

    // Re-enable, then no enabled takes → explicit error.
    store.set_enabled("take-0001", false).unwrap();
    assert!(matches!(
        rebuild_deliverable(&store, &lib),
        Err(CaptureError::NoEnabledTakes)
    ));
}

// ── Concurrent finishes (store_lock) ─────────────────────────────────
