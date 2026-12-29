use super::*;

#[test]
fn plan_places_nonoverlapping_segments_whole_in_media_order() {
    // a at media 0 (1.25x, 4s wall = 5s media); b at media 8000 (1x, 2s).
    let plan =
        plan_stitch(&[timed("a", 0, 1.25, 4000), timed("b", 8000, 1.0, 2000)])
            .unwrap();
    assert_eq!(plan.len(), 2);
    assert_eq!(plan[0].delay_ms, 0);
    assert_eq!(plan[0].atempo, Some(1.0 / 1.25));
    assert_eq!((plan[0].trim_start_ms, plan[0].trim_end_ms), (0, 4000));
    assert_eq!(plan[1].delay_ms, 8000);
    assert_eq!(plan[1].atempo, None);
    assert_eq!((plan[1].trim_start_ms, plan[1].trim_end_ms), (0, 2000));
}

#[test]
fn plan_rejects_out_of_range_rates_as_timeline_suspect() {
    assert!(matches!(
        plan_stitch(&[timed("a", 0, 2.5, 1000)]).unwrap_err(),
        CaptureError::RateOutOfRange(_)
    ));
    assert!(matches!(
        plan_stitch(&[timed("a", 0, 0.4, 1000)]).unwrap_err(),
        CaptureError::RateOutOfRange(_)
    ));
}

#[test]
fn replay_keeps_only_the_first_take_in_the_overlap() {
    // A covers 0..15000; B (recorded later) replays 5000..10000 — the
    // replay is ignored, the first listen (A) stays whole.
    let plan =
        plan_stitch(&[timed("A", 0, 1.0, 15000), timed("B", 5000, 1.0, 5000)])
            .unwrap();
    assert_eq!(clip_ranges(&plan), vec![(0, 15000, "A".into())]);
    assert!(
        plan.iter().all(|s| !s.input.ends_with("B.webm")),
        "the replay contributes nothing"
    );
}

#[test]
fn re_recording_the_same_span_keeps_the_first_take() {
    // B re-records A's exact range — the later take drops out, first wins.
    let plan =
        plan_stitch(&[timed("A", 0, 1.0, 5000), timed("B", 0, 1.0, 5000)])
            .unwrap();
    assert_eq!(plan.len(), 1);
    assert!(plan[0].input.ends_with("A.webm"));
}

#[test]
fn first_take_wins_over_repeated_replays() {
    // A 0..15000; B and C each replay 5000..10000 to study — both ignored,
    // only the first listen (A) survives.
    let plan = plan_stitch(&[
        timed("A", 0, 1.0, 15000),
        timed("B", 5000, 1.0, 5000),
        timed("C", 5000, 1.0, 5000),
    ])
    .unwrap();
    assert!(
        plan.iter().all(|s| s.input.ends_with("A.webm")),
        "only the first take survives"
    );
    assert_eq!(clip_ranges(&plan), vec![(0, 15000, "A".into())]);
}

#[test]
fn rate_corrected_later_take_trims_in_source_wall_clock() {
    // A (1x) covers 0..5000 first. B (1.25x) media start 4000, 4s wall = 5s
    // media → 4000..9000, recorded later. First-listen-wins: A keeps
    // 4000..5000, so B contributes only 5000..9000, trimmed in its sped-up
    // source.
    let plan =
        plan_stitch(&[timed("A", 0, 1.0, 5000), timed("B", 4000, 1.25, 4000)])
            .unwrap();
    let a = plan.iter().find(|s| s.input.ends_with("A.webm")).unwrap();
    assert_eq!(
        (a.delay_ms, a.trim_start_ms, a.trim_end_ms, a.atempo),
        (0, 0, 5000, None)
    );
    let b = plan.iter().find(|s| s.input.ends_with("B.webm")).unwrap();
    // media 5000..9000 in B's source: (m - 4000) / 1.25 → 800..4000.
    assert_eq!(
        (b.delay_ms, b.trim_start_ms, b.trim_end_ms, b.atempo),
        (5000, 800, 4000, Some(1.0 / 1.25))
    );
}

#[test]
fn parses_ffmpeg_progress_time() {
    assert_eq!(parse_hhmmss_ms("00:00:04.50"), Some(4500));
    assert_eq!(parse_hhmmss_ms("01:02:03.000"), Some(3_723_000));
    assert_eq!(parse_hhmmss_ms("nope"), None);
    assert_eq!(
        parse_last_time_ms(
            "x time=00:00:01.00 y\nz time=00:00:06.25 bitrate=1"
        ),
        Some(6250)
    );
}

#[test]
fn merge_ranges_sorts_merges_overlapping_and_adjacent_keeps_gaps() {
    // Unsorted input with an overlap (2000..4000 ∩ 3000..5000), an
    // adjacent pair (5000..8000 touches 8000..9000), and a real gap.
    let merged = merge_ranges(vec![
        (8000, 9000),
        (0, 1000),
        (3000, 5000),
        (2000, 4000),
        (5000, 8000),
    ]);
    assert_eq!(merged, vec![(0, 1000), (2000, 9000)]);
    // Empty in → empty out; a single range is returned unchanged.
    assert_eq!(merge_ranges(vec![]), vec![]);
    assert_eq!(merge_ranges(vec![(10, 20)]), vec![(10, 20)]);
    // A range fully contained in another doesn't shrink the merged span.
    assert_eq!(
        merge_ranges(vec![(0, 10_000), (2000, 3000)]),
        vec![(0, 10_000)]
    );
}
