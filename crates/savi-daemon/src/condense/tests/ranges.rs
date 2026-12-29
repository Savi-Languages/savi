use super::*;

#[test]
fn merge_pads_lines_and_clamps_at_zero() {
    let spans = merge_spans(&[sub(0, 100, 1000)], None);
    assert_eq!(
        spans,
        vec![Span {
            start_ms: 0,
            end_ms: 1250
        }]
    );
}

#[test]
fn merge_clamps_at_total_duration_and_drops_lines_past_the_end() {
    let spans = merge_spans(
        &[sub(0, 9000, 9900), sub(1, 12_000, 13_000)],
        Some(10_000),
    );
    assert_eq!(
        spans,
        vec![Span {
            start_ms: 8750,
            end_ms: 10_000
        }]
    );
}

// ── Full-audio spans (play-time condensation, SV-30 follow-up) ───────

#[test]
fn full_spans_are_the_audible_coverage_not_line_windows() {
    // The deliverable keeps EVERYTHING that was audibly captured —
    // condensing to dialogue is a play-time choice now, because cutting
    // the connective audio harms episodic recall (founder call).
    let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
    assert_eq!(
        spans,
        vec![Span {
            start_ms: 10_000,
            end_ms: 25_000
        }]
    );

    // Clamped into the real audio; degenerate ranges vanish.
    let spans = full_spans(
        Some(&[(-500, 4_000), (6_000, 6_000), (28_000, 99_000)]),
        Some(30_000),
    );
    assert_eq!(
        spans,
        vec![
            Span {
                start_ms: 0,
                end_ms: 4_000
            },
            Span {
                start_ms: 28_000,
                end_ms: 30_000
            }
        ]
    );
}

#[test]
fn full_spans_default_to_the_whole_source_without_coverage_info() {
    // The manual-ingest path has no coverage ranges: the whole file is
    // the capture.
    let spans = full_spans(None, Some(30_000));
    assert_eq!(
        spans,
        vec![Span {
            start_ms: 0,
            end_ms: 30_000
        }]
    );
    assert!(
        full_spans(None, None).is_empty(),
        "nothing measurable → no spans"
    );
}

#[test]
fn full_sidecar_keeps_lines_in_place_and_clamps_edge_leaners() {
    // One span covering [10s, 25s]. A fully-inside line keeps its
    // position; a line leaning over the coverage edge (pulled in by the
    // lines_in_ranges PAD tolerance) is CLAMPED to the span instead of
    // failing the whole rebuild.
    let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
    let lines = vec![sub(0, 9_900, 11_000), sub(1, 20_000, 21_000)];
    let meta = SidecarMeta {
        title: None,
        source: None,
        lang: None,
        caption_trust: None,
    };
    let sidecar =
        build_sidecar_clamped(&lines, &spans, Some(30_000), meta).unwrap();

    assert_eq!(sidecar.lines.len(), 2);
    // Edge leaner: padded window [9650, 11250] clamps to the span start.
    assert_eq!(sidecar.lines[0].start_ms, 0);
    assert_eq!(sidecar.lines[0].end_ms, 1_250);
    assert_eq!(sidecar.lines[0].source_start_ms, 9_900);
    // Interior line: padded [19750, 21250] − span start 10_000.
    assert_eq!(sidecar.lines[1].start_ms, 9_750);
    assert_eq!(sidecar.lines[1].end_ms, 11_250);
}

#[test]
fn full_sidecar_drops_a_line_with_no_covering_span() {
    let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
    let lines = vec![sub(0, 2_000, 3_000), sub(1, 20_000, 21_000)];
    let meta = SidecarMeta {
        title: None,
        source: None,
        lang: None,
        caption_trust: None,
    };
    let sidecar =
        build_sidecar_clamped(&lines, &spans, Some(30_000), meta).unwrap();
    assert_eq!(sidecar.lines.len(), 1, "uncaptured dialogue is not listed");
    assert_eq!(sidecar.lines[0].index, 1);
}

#[test]
fn merge_joins_when_padded_gap_is_below_threshold() {
    // Padded: [750, 2250] and [3449, 4750] — gap 1199 < 1200 → one span.
    let spans = merge_spans(&[sub(0, 1000, 2000), sub(1, 3699, 4500)], None);
    assert_eq!(
        spans,
        vec![Span {
            start_ms: 750,
            end_ms: 4750
        }]
    );
}

#[test]
fn merge_keeps_spans_separate_at_or_above_threshold() {
    // Padded: [750, 2250] and [3450, 4750] — gap exactly 1200 → no join.
    let spans = merge_spans(&[sub(0, 1000, 2000), sub(1, 3700, 4500)], None);
    assert_eq!(
        spans,
        vec![
            Span {
                start_ms: 750,
                end_ms: 2250
            },
            Span {
                start_ms: 3450,
                end_ms: 4750
            }
        ]
    );
}

#[test]
fn merge_swallows_overlapping_simultaneous_cues() {
    // A sign cue inside a dialogue cue (negative gap) merges cleanly.
    let spans = merge_spans(&[sub(0, 1000, 3000), sub(1, 1500, 2000)], None);
    assert_eq!(
        spans,
        vec![Span {
            start_ms: 750,
            end_ms: 3250
        }]
    );
}

// ── Covered-range filtering (partial captures) ───────────────────────

#[test]
fn lines_in_ranges_keeps_only_lines_inside_a_single_range() {
    let kept = lines_in_ranges(&ranged_lines(), &[(0, 3000)], 250);
    assert_eq!(
        kept_indexes(&kept),
        vec![0],
        "only the 0-2000ms line overlaps (0,3000)"
    );
}

#[test]
fn lines_in_ranges_keeps_lines_across_multiple_disjoint_ranges() {
    let kept =
        lines_in_ranges(&ranged_lines(), &[(0, 3000), (99_000, 103_000)], 250);
    assert_eq!(
        kept_indexes(&kept),
        vec![0, 2],
        "first and third lines are covered; the 10-12s line falls in the \
             gap"
    );
}

#[test]
fn lines_in_ranges_pad_pulls_in_a_line_just_outside_a_range() {
    // Range ends 200ms before the 10000ms line starts. With pad 250 the
    // padded line window reaches back into the range and is kept; with no
    // pad the same line is dropped (proving the slack is what catches it).
    let lines = ranged_lines();
    let just_short = &[(0, 9800)];
    assert_eq!(
        kept_indexes(&lines_in_ranges(&lines, just_short, 250)),
        vec![0, 1],
        "pad 250 bridges the 200ms gap to the 10-12s line"
    );
    assert_eq!(
        kept_indexes(&lines_in_ranges(&lines, just_short, 0)),
        vec![0],
        "without pad the 10-12s line is outside (0,9800)"
    );
}

#[test]
fn lines_in_ranges_empty_ranges_keeps_nothing() {
    let kept = lines_in_ranges(&ranged_lines(), &[], 250);
    assert!(kept.is_empty(), "no covered audio → no kept lines");
}

// ── Sidecar offset remap ─────────────────────────────────────────────
